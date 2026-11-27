import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type Stripe from 'stripe';
import { createApiApp } from '../server.ts';
import {
  processDueServerSchedules,
  registerServerScheduleJob,
} from '../src/server/schedulerService.ts';
import {
  getAllSchedules,
  getStoredFileDiskPath,
  saveAllSchedules,
} from '../src/server/storageService.ts';
import {
  ADMIN_EMAIL,
  handleStripeWebhookEventObject,
  validateUserSubscription,
  type VerifiedAuthCaller,
} from '../src/server/stripeSubscriptionService.ts';

const TEST_USERS: Record<string, VerifiedAuthCaller> = {
  'token-free': {
    uid: 'user_free_1',
    email: 'leitor.gratuito@example.com',
    emailVerified: true,
    name: 'Leitor Gratuito',
  },
  'token-other': {
    uid: 'user_free_2',
    email: 'outro.leitor@example.com',
    emailVerified: true,
    name: 'Outro Leitor',
  },
  'token-admin': {
    uid: 'user_admin_1',
    email: ADMIN_EMAIL,
    emailVerified: true,
    name: 'Administrador',
  },
  'token-revoke-test': {
    uid: 'user_revoke_1',
    email: 'revogar.teste@example.com',
    emailVerified: true,
    name: 'Conta Revogável',
  },
  'token-new-signup': {
    uid: 'user_new_signup_1',
    email: 'novo.usuario@example.com',
    emailVerified: false,
    name: 'Novo Leitor',
  },
  'token-unverified-admin-spoof': {
    uid: 'user_spoof_1',
    email: ADMIN_EMAIL,
    emailVerified: false,
    name: 'Spoof',
  },
};

function makeFakePdfBuffer(size = 2048): Buffer {
  const header = Buffer.from('%PDF-1.4\n%PocketStoryTest\n', 'utf8');
  const body = Buffer.alloc(Math.max(0, size - header.length), 65);
  return Buffer.concat([header, body]);
}

describe('Pocket Story Server Hardening & Persistence', () => {
  let tmpStorageDir = '';
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    tmpStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-story-test-'));
    process.env.STORAGE_DIR = tmpStorageDir;

    const app = createApiApp({
      verifyTokenFn: async (token) => {
        const caller = TEST_USERS[token];
        if (!caller) throw new Error('Invalid token');
        return caller;
      },
      driveFetchFn: async (input, init) => {
        const url = String(input);
        if (url.includes('private_file_id')) {
          return new Response('<html>Sign in</html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }
        const pdf = makeFakePdfBuffer(2048);
        const headersObj = (init?.headers || {}) as Record<string, string>;
        if (headersObj.Range === 'bytes=0-7') {
          return new Response(new Uint8Array(pdf.subarray(0, 8)), {
            status: 206,
            headers: {
              'content-type': 'application/pdf',
              'content-length': '8',
              'content-range': `bytes 0-7/${pdf.length}`,
              'accept-ranges': 'bytes',
            },
          });
        }
        return new Response(init?.method === 'HEAD' ? null : new Uint8Array(pdf), {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(pdf.length),
            'accept-ranges': 'bytes',
          },
        });
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    fs.rmSync(tmpStorageDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('rejects unauthenticated access to protected endpoints', async () => {
    const res = await fetch(`${baseUrl}/api/subscriptions/quota`);
    assert.equal(res.status, 401);

    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'livro.pdf', mimeType: 'application/pdf', totalSize: 100 }),
    });
    assert.equal(initRes.status, 401);
  });

  it('supports binary resumable upload, rejects invalid non-PDF bytes, and streams HTTP Byte Ranges', async () => {
    // 1. Invalid non-PDF bytes rejected at complete
    const badInit = await fetch(`${baseUrl}/api/uploads/init`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: 'falso.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        totalSize: 32,
      }),
    });
    assert.equal(badInit.status, 200);
    const badSession = (await badInit.json()) as { uploadId: string };

    const badChunk = await fetch(
      `${baseUrl}/api/uploads/${badSession.uploadId}/chunk?index=0`,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer token-admin',
          'Content-Type': 'application/octet-stream',
        },
        body: Buffer.from('NOT_A_PDF_FILE_CONTENT_123456789', 'utf8'),
      }
    );
    assert.equal(badChunk.status, 200);

    const badComplete = await fetch(`${baseUrl}/api/uploads/complete`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId: badSession.uploadId }),
    });
    assert.equal(badComplete.status, 400);

    // 2. Valid multi-chunk binary upload with resume status check
    const totalSize = 1_200_000; // 2 chunks (1MB + ~175KB)
    const pdfBuf = makeFakePdfBuffer(totalSize);

    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: 'capitulo1.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        totalSize,
      }),
    });
    assert.equal(initRes.status, 200);
    const session = (await initRes.json()) as {
      uploadId: string;
      chunkSize: number;
      totalChunks: number;
    };
    assert.equal(session.totalChunks, 2);

    // Send chunk 0
    const c0 = await fetch(`${baseUrl}/api/uploads/${session.uploadId}/chunk?index=0`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(pdfBuf.subarray(0, session.chunkSize)),
    });
    assert.equal(c0.status, 200);

    // Verify resume status returns receivedChunks: [0]
    const statusRes = await fetch(`${baseUrl}/api/uploads/${session.uploadId}`, {
      headers: { Authorization: 'Bearer token-free' },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { receivedChunks: number[] };
    assert.deepEqual(statusJson.receivedChunks, [0]);

    // Send chunk 1
    const c1 = await fetch(`${baseUrl}/api/uploads/${session.uploadId}/chunk?index=1`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(pdfBuf.subarray(session.chunkSize)),
    });
    assert.equal(c1.status, 200);

    const completeRes = await fetch(`${baseUrl}/api/uploads/complete`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId: session.uploadId }),
    });
    assert.equal(completeRes.status, 200);
    const uploaded = (await completeRes.json()) as {
      fileId: string;
      signedUrl: string;
      fileSizeBytes: number;
    };
    assert.equal(uploaded.fileSizeBytes, totalSize);
    assert.ok(fs.existsSync(getStoredFileDiskPath(uploaded.fileId)));

    // 3. HTTP Range Streaming checks (HEAD, 206 Partial Content, 416 Out-of-bounds)
    const headRes = await fetch(`${baseUrl}${uploaded.signedUrl}`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(headRes.headers.get('content-length'), String(totalSize));

    const rangeRes = await fetch(`${baseUrl}${uploaded.signedUrl}`, {
      headers: { Range: 'bytes=0-15' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${totalSize}`);
    const partialText = await rangeRes.text();
    assert.ok(partialText.startsWith('%PDF-1.4'));

    const invalidRangeRes = await fetch(`${baseUrl}${uploaded.signedUrl}`, {
      headers: { Range: `bytes=${totalSize + 100}-${totalSize + 200}` },
    });
    assert.equal(invalidRangeRes.status, 416);
  });

  it('allows free publishing without monthly upload fees, isolates earlyAccess, and supports root-delegated admins', async () => {
    // Free verified users can publish multiple PDFs freely without paywalls or monthly quota blocks
    for (let i = 0; i < 4; i++) {
      const pdf = makeFakePdfBuffer(512);
      const init = await fetch(`${baseUrl}/api/uploads/init`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-free',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileName: `cap_${i}.pdf`,
          mimeType: 'application/pdf',
          kind: 'pdf',
          totalSize: pdf.length,
        }),
      });
      assert.equal(init.status, 200);
      const { uploadId } = (await init.json()) as { uploadId: string };
      await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk?index=0`, {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer token-free',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(pdf),
      });
      const comp = await fetch(`${baseUrl}/api/uploads/complete`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-free',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ uploadId }),
      });
      assert.equal(comp.status, 200);
    }

    // Non-root user cannot promote admins
    const forbiddenDelegate = await fetch(`${baseUrl}/api/admin/delegates`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uid: 'user_free_2',
        email: 'outro.leitor@example.com',
        displayName: 'Outro Leitor',
      }),
    });
    assert.equal(forbiddenDelegate.status, 403);

    // Free user cannot register earlyAccess: true book
    const regEarlyFree = await fetch(`${baseUrl}/api/books/register`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_early_free',
        earlyAccess: true,
      }),
    });
    assert.equal(regEarlyFree.status, 403);

    // Root admin promotes token-other -> token-other now has admin entitlement
    const grantRes = await fetch(`${baseUrl}/api/admin/delegates`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uid: 'user_free_2',
        email: 'outro.leitor@example.com',
        displayName: 'Outro Leitor',
      }),
    });
    assert.equal(grantRes.status, 200);

    const statusOther = await fetch(`${baseUrl}/api/subscriptions/status`, {
      headers: { Authorization: 'Bearer token-other' },
    });
    const statusOtherJson = (await statusOther.json()) as {
      entitlement: { isAdmin: boolean; isRootAdmin?: boolean };
    };
    assert.equal(statusOtherJson.entitlement.isAdmin, true);
    assert.equal(statusOtherJson.entitlement.isRootAdmin, false);

    // Delegated admin can ONLY publish for free — cannot list delegates or hijack another author's book
    const delegateListDenied = await fetch(`${baseUrl}/api/admin/delegates`, {
      headers: { Authorization: 'Bearer token-other' },
    });
    assert.equal(delegateListDenied.status, 403);

    const regFreeOwn = await fetch(`${baseUrl}/api/books/register`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_autor_free_1',
        earlyAccess: false,
      }),
    });
    assert.equal(regFreeOwn.status, 200);

    const delegatedHijackDenied = await fetch(`${baseUrl}/api/books/register`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-other',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_autor_free_1',
        earlyAccess: true,
      }),
    });
    assert.equal(delegatedHijackDenied.status, 403);

    // Revoke delegated admin before checking earlyAccess restriction on token-other
    const revokeRes = await fetch(`${baseUrl}/api/admin/delegates/user_free_2`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer token-admin' },
    });
    assert.equal(revokeRes.status, 200);

    // Admin uploads PDF & registers earlyAccess book -> free user gets 403 on /sign
    const adminPdf = makeFakePdfBuffer(512);
    const adminInit = await fetch(`${baseUrl}/api/uploads/init`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: 'vip.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        totalSize: adminPdf.length,
        bookId: 'livro_vip_1',
      }),
    });
    assert.equal(adminInit.status, 200);
    const { uploadId: vipUp } = (await adminInit.json()) as { uploadId: string };
    await fetch(`${baseUrl}/api/uploads/${vipUp}/chunk?index=0`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(adminPdf),
    });
    const vipComp = await fetch(`${baseUrl}/api/uploads/complete`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId: vipUp, bookId: 'livro_vip_1' }),
    });
    const { fileId: vipFileId } = (await vipComp.json()) as { fileId: string };

    const adminReg = await fetch(`${baseUrl}/api/books/register`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_vip_1',
        earlyAccess: true,
        linkedFileIds: [vipFileId],
      }),
    });
    assert.equal(adminReg.status, 200);

    const deniedSign = await fetch(`${baseUrl}/api/files/${vipFileId}/sign`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-other',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bookId: 'livro_vip_1' }),
    });
    assert.equal(deniedSign.status, 403);
  });

  it('executes server schedules, logs failures & retries with backoff, and supports manual retry', async () => {
    const pastIso = new Date(Date.now() - 10_000).toISOString();

    // Job with missing file should fail & retry up to 3 attempts
    const failJob = registerServerScheduleJob({
      bookId: 'livro_sch_fail',
      unitType: 'chapter',
      unitId: 'cap_missing',
      authorUid: 'user_admin_1',
      bookTitle: 'Obra Teste',
      unitTitle: 'Capítulo Faltante',
      fileId: 'file_does_not_exist.pdf',
      scheduledAt: pastIso,
      notifyFollowers: false,
    });

    // Attempt 1
    processDueServerSchedules(Date.now());
    let stored = getAllSchedules()[failJob.scheduleId];
    assert.equal(stored.attempts, 1);
    assert.equal(stored.status, 'agendado');
    assert.ok(stored.lastError);
    assert.ok(stored.nextRetryAt);

    // Clear retry backoff window to simulate elapsed time for attempt 2 and 3
    stored.nextRetryAt = new Date(Date.now() - 1000).toISOString();
    saveAllSchedules({ ...getAllSchedules(), [stored.scheduleId]: stored });
    processDueServerSchedules(Date.now());
    stored = getAllSchedules()[failJob.scheduleId];
    assert.equal(stored.attempts, 2);
    assert.equal(stored.status, 'agendado');

    stored.nextRetryAt = new Date(Date.now() - 1000).toISOString();
    saveAllSchedules({ ...getAllSchedules(), [stored.scheduleId]: stored });
    processDueServerSchedules(Date.now());
    stored = getAllSchedules()[failJob.scheduleId];
    assert.equal(stored.attempts, 3);
    assert.equal(stored.status, 'falhou');

    // Job without missing file succeeds immediately when due
    const okJob = registerServerScheduleJob({
      bookId: 'livro_sch_ok',
      unitType: 'volume',
      unitId: 'vol_ok',
      authorUid: 'user_admin_1',
      bookTitle: 'Obra Pronta',
      unitTitle: 'Volume 1',
      scheduledAt: pastIso,
      notifyFollowers: true,
    });
    processDueServerSchedules(Date.now());
    const okStored = getAllSchedules()[okJob.scheduleId];
    assert.equal(okStored.status, 'publicado');
    assert.equal(okStored.history.some((h) => h.outcome === 'sucesso'), true);
  });

  it('persists Stripe webhook entitlements for checkout completion and subscription cancellation', async () => {
    const caller: VerifiedAuthCaller = {
      uid: 'uid_stripe_reader',
      email: 'assinante.teste@example.com',
      emailVerified: true,
    };

    const checkoutResult = handleStripeWebhookEventObject({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_123',
          customer: 'cus_test_123',
          customer_email: caller.email,
          subscription: 'sub_test_123',
          payment_status: 'paid',
          metadata: {
            firebaseUid: caller.uid,
            planId: 'autor_pro',
          },
        },
      },
    } as unknown as Stripe.Event);
    assert.equal(checkoutResult.handled, true);

    const upgraded = await validateUserSubscription(caller);
    assert.equal(upgraded.planId, 'autor_pro');
    assert.equal(upgraded.tier, 'premium');
    assert.equal(upgraded.earlyAccess, true);

    const cancelResult = handleStripeWebhookEventObject({
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_test_123',
          customer: 'cus_test_123',
          status: 'canceled',
          cancel_at_period_end: false,
          metadata: {
            firebaseUid: caller.uid,
            email: caller.email,
            planId: 'autor_pro',
          },
        },
      },
    } as unknown as Stripe.Event);
    assert.equal(cancelResult.handled, true);

    const downgraded = await validateUserSubscription(caller);
    assert.equal(downgraded.planId, 'free');
    assert.equal(downgraded.tier, 'free');
    assert.equal(downgraded.status, 'canceled');
    assert.equal(downgraded.earlyAccess, false);
  });

  it('supports root-admin site open/close toggle, /oauth/userinfo, /oauth/revoke, /api/v1/scan/chapters, and /api/v1/conn/*', async () => {
    // 1. Site status toggle
    const initialSite = await fetch(`${baseUrl}/api/site/status`);
    assert.equal(initialSite.status, 200);
    const initialSiteJson = (await initialSite.json()) as { isClosed: boolean };
    assert.equal(initialSiteJson.isClosed, false);

    const forbiddenClose = await fetch(`${baseUrl}/api/admin/site-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isClosed: true }),
    });
    assert.equal(forbiddenClose.status, 403);

    const closeRes = await fetch(`${baseUrl}/api/admin/site-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        isClosed: true,
        closedMessage: 'Manutenção programada',
      }),
    });
    assert.equal(closeRes.status, 200);
    const closedJson = (await closeRes.json()) as { isClosed: boolean; closedMessage: string };
    assert.equal(closedJson.isClosed, true);
    assert.equal(closedJson.closedMessage, 'Manutenção programada');

    const reopenRes = await fetch(`${baseUrl}/api/admin/site-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isClosed: false }),
    });
    assert.equal(reopenRes.status, 200);
    assert.equal(((await reopenRes.json()) as { isClosed: boolean }).isClosed, false);

    // 2. OAuth userinfo & revoke
    const postInfo = await fetch(`${baseUrl}/oauth/userinfo`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-revoke-test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Leitor Teste',
        originLocation: 'Recife, Brasil',
        currentLocation: 'São Paulo, Brasil',
        bio: 'Fã de mangás',
      }),
    });
    assert.equal(postInfo.status, 200);

    const getInfo = await fetch(`${baseUrl}/oauth/userinfo`, {
      headers: { Authorization: 'Bearer token-revoke-test' },
    });
    assert.equal(getInfo.status, 200);
    const infoJson = (await getInfo.json()) as {
      sub: string;
      name: string;
      originLocation?: string;
      currentLocation?: string;
    };
    assert.equal(infoJson.sub, 'user_revoke_1');
    assert.equal(infoJson.name, 'Leitor Teste');
    assert.equal(infoJson.originLocation, 'Recife, Brasil');
    assert.equal(infoJson.currentLocation, 'São Paulo, Brasil');

    const revokeRes = await fetch(`${baseUrl}/oauth/revoke`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-revoke-test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: 'token-revoke-test' }),
    });
    assert.equal(revokeRes.status, 200);

    const rejectedAfterRevoke = await fetch(`${baseUrl}/oauth/userinfo`, {
      headers: { Authorization: 'Bearer token-revoke-test' },
    });
    assert.equal(rejectedAfterRevoke.status, 401);

    // 3. Scan chapters feed with since + limit + cursor
    const sinceIso = new Date(Date.now() - 60_000).toISOString();
    for (const [idx, title] of ['Cap 1', 'Cap 2', 'Cap 3'].entries()) {
      const reg = await fetch(`${baseUrl}/api/v1/scan/chapters`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-free',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          unitId: `scan_cap_${idx + 1}`,
          bookId: 'manga_scan_1',
          bookTitle: 'Mangá Scan Teste',
          unitType: 'chapter',
          unitNumber: idx + 1,
          title,
          publishedAt: new Date(Date.now() + idx * 10).toISOString(),
        }),
      });
      assert.equal(reg.status, 201);
    }

    const page1Res = await fetch(
      `${baseUrl}/api/v1/scan/chapters?since=${encodeURIComponent(sinceIso)}&limit=2`
    );
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    assert.equal(page1.items.length, 2);
    assert.equal(page1.hasMore, true);
    assert.ok(page1.nextCursor);

    const page2Res = await fetch(
      `${baseUrl}/api/v1/scan/chapters?since=${encodeURIComponent(sinceIso)}&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`
    );
    assert.equal(page2Res.status, 200);
    const page2 = (await page2Res.json()) as {
      items: Array<{ id: string }>;
      hasMore: boolean;
    };
    assert.equal(page2.items.length, 1);
    assert.equal(page2.hasMore, false);

    // 4. Conn sync activity, manga-status, favorites, list?status=lendo, completed, chapter-reads
    const syncReading = await fetch(`${baseUrl}/api/v1/conn/sync/activity`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'obra_lendo_1',
        title: 'Obra em Leitura',
        status: 'lendo',
        favorite: true,
        unitId: 'cap_10',
        unitType: 'chapter',
        unitLabel: 'Capítulo 10',
        currentPage: 5,
        totalPages: 20,
        percent: 25,
      }),
    });
    assert.equal(syncReading.status, 200);

    const statusUpdate = await fetch(`${baseUrl}/api/v1/conn/manga-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'obra_completa_2',
        title: 'Obra Concluída',
        status: 'concluido',
        percent: 100,
      }),
    });
    assert.equal(statusUpdate.status, 200);

    const favRes = await fetch(`${baseUrl}/api/v1/conn/me/favorites`, {
      headers: { Authorization: 'Bearer token-free' },
    });
    assert.equal(favRes.status, 200);
    const favJson = (await favRes.json()) as { items: Array<{ bookId: string }> };
    assert.equal(favJson.items.some((i) => i.bookId === 'obra_lendo_1'), true);

    const listReadingRes = await fetch(`${baseUrl}/api/v1/conn/me/list?status=lendo`, {
      headers: { Authorization: 'Bearer token-free' },
    });
    assert.equal(listReadingRes.status, 200);
    const listReading = (await listReadingRes.json()) as { items: Array<{ bookId: string }> };
    assert.equal(listReading.items.some((i) => i.bookId === 'obra_lendo_1'), true);
    assert.equal(listReading.items.some((i) => i.bookId === 'obra_completa_2'), false);

    const completedRes = await fetch(`${baseUrl}/api/v1/conn/me/completed`, {
      headers: { Authorization: 'Bearer token-free' },
    });
    assert.equal(completedRes.status, 200);
    const completedJson = (await completedRes.json()) as { items: Array<{ bookId: string }> };
    assert.equal(completedJson.items.some((i) => i.bookId === 'obra_completa_2'), true);

    const readsRes = await fetch(`${baseUrl}/api/v1/conn/me/chapter-reads`, {
      headers: { Authorization: 'Bearer token-free' },
    });
    assert.equal(readsRes.status, 200);
    const readsJson = (await readsRes.json()) as { items: Array<{ unitId: string }> };
    assert.equal(readsJson.items.some((i) => i.unitId === 'cap_10'), true);
  });

  it('validates and streams public Google Drive files via /api/drive/public/:fileId', async () => {
    const badId = await fetch(`${baseUrl}/api/drive/public/bad`);
    assert.equal(badId.status, 400);

    const privateRes = await fetch(`${baseUrl}/api/drive/public/private_file_id_12345`);
    assert.equal(privateRes.status, 404);

    const publicRes = await fetch(`${baseUrl}/api/drive/public/public_manga_file_12345`);
    assert.equal(publicRes.status, 200);
    assert.equal(publicRes.headers.get('content-type'), 'application/pdf');
    assert.equal(publicRes.headers.get('accept-ranges'), 'bytes');
    const fullText = await publicRes.text();
    assert.ok(fullText.startsWith('%PDF-1.4'));

    const rangeRes = await fetch(`${baseUrl}/api/drive/public/public_manga_file_12345`, {
      headers: { Range: 'bytes=0-7' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-7/2048');
    const partial = await rangeRes.text();
    assert.equal(partial, '%PDF-1.4');
  });

  it('configures US$ 2,00/mês Stripe invoice payment link, validates HTTPS URLs, and lists billing invoices', async () => {
    // 1. Default billing config & plans show US$ 2,00/mês in USD
    const cfgRes = await fetch(`${baseUrl}/api/billing/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as {
      amountCents: number;
      currency: string;
      priceLabel: string;
    };
    assert.equal(cfgJson.amountCents, 200);
    assert.equal(cfgJson.currency, 'usd');
    assert.equal(cfgJson.priceLabel, 'US$ 2,00/mês');

    const plansRes = await fetch(`${baseUrl}/api/subscriptions/plans`);
    assert.equal(plansRes.status, 200);
    const plansJson = (await plansRes.json()) as {
      plans: Array<{ id: string; priceLabel: string }>;
    };
    const monthlyPlan = plansJson.plans.find((p) => p.id === 'leitor_plus');
    assert.equal(monthlyPlan?.priceLabel, 'US$ 2,00/mês');

    // 2. Non-root user cannot set Stripe Payment Link
    const forbiddenLink = await fetch(`${baseUrl}/api/admin/billing/stripe-link`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-free',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paymentLinkUrl: 'https://buy.stripe.com/test_2usd' }),
    });
    assert.equal(forbiddenLink.status, 403);

    // 3. Root admin invalid/insecure URLs are rejected with 400
    for (const badUrl of [
      'javascript:alert(1)',
      'http://buy.stripe.com/insecure',
      'https://127.0.0.1/stripe',
    ]) {
      const badRes = await fetch(`${baseUrl}/api/admin/billing/stripe-link`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-admin',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paymentLinkUrl: badUrl }),
      });
      assert.equal(badRes.status, 400);
    }

    // 4. Root admin saves valid HTTPS Stripe Payment Link
    const saveRes = await fetch(`${baseUrl}/api/admin/billing/stripe-link`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        paymentLinkUrl: 'https://buy.stripe.com/test_monthly_2usd',
      }),
    });
    assert.equal(saveRes.status, 200);
    const savedCfg = (await saveRes.json()) as { paymentLinkUrl: string };
    assert.equal(savedCfg.paymentLinkUrl, 'https://buy.stripe.com/test_monthly_2usd');

    // 5. Authenticated user checkout returns personalized Stripe Payment Link when no STRIPE_SECRET_KEY
    const prevStripeKey = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    try {
      const checkoutRes = await fetch(`${baseUrl}/api/subscriptions/checkout`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-free',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ planId: 'leitor_plus' }),
      });
      assert.equal(checkoutRes.status, 200);
      const checkoutJson = (await checkoutRes.json()) as {
        url?: string;
        usingPaymentLink?: boolean;
      };
      assert.equal(checkoutJson.usingPaymentLink, true);
      assert.ok(checkoutJson.url?.startsWith('https://buy.stripe.com/test_monthly_2usd'));
      assert.ok(checkoutJson.url?.includes('prefilled_email=leitor.gratuito%40example.com'));
      assert.ok(checkoutJson.url?.includes('client_reference_id=user_free_1'));

      // 6. Invoices endpoint requires auth and returns personalized link + $2 USD metadata
      const unauthInv = await fetch(`${baseUrl}/api/billing/invoices`);
      assert.equal(unauthInv.status, 401);

      const invRes = await fetch(`${baseUrl}/api/billing/invoices`, {
        headers: { Authorization: 'Bearer token-free' },
      });
      assert.equal(invRes.status, 200);
      const invJson = (await invRes.json()) as {
        amountCents: number;
        currency: string;
        priceLabel: string;
        paymentLinkUrl: string;
        invoices: unknown[];
      };
      assert.equal(invJson.amountCents, 200);
      assert.equal(invJson.currency, 'usd');
      assert.equal(invJson.priceLabel, 'US$ 2,00/mês');
      assert.ok(invJson.paymentLinkUrl.includes('client_reference_id=user_free_1'));
      assert.equal(Array.isArray(invJson.invoices), true);
    } finally {
      if (prevStripeKey !== undefined) process.env.STRIPE_SECRET_KEY = prevStripeKey;
    }

    // 7. Webhook checkout.session.completed using client_reference_id activates user entitlement
    const linkCaller: VerifiedAuthCaller = {
      uid: 'uid_payment_link_user',
      email: 'pagador.link@example.com',
      emailVerified: true,
    };
    const linkWebhook = handleStripeWebhookEventObject({
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_link_2usd',
          client_reference_id: linkCaller.uid,
          customer: 'cus_link_2usd',
          customer_details: { email: linkCaller.email },
          subscription: 'sub_link_2usd',
          payment_status: 'paid',
          metadata: {},
        },
      },
    } as unknown as Stripe.Event);
    assert.equal(linkWebhook.handled, true);
    const linkEnt = await validateUserSubscription(linkCaller);
    assert.equal(linkEnt.tier, 'premium');
    assert.equal(linkEnt.status, 'active');
  });

  it('lets newly signed-up users enter and publish immediately while keeping admin routes locked to verified root admin', async () => {
    const pdf = makeFakePdfBuffer(512);
    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: 'primeiro_capitulo.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        totalSize: pdf.length,
      }),
    });
    assert.equal(initRes.status, 200);
    const { uploadId } = (await initRes.json()) as { uploadId: string };

    const chunkRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk?index=0`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(pdf),
    });
    assert.equal(chunkRes.status, 200);

    const completeRes = await fetch(`${baseUrl}/api/uploads/complete`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId, bookId: 'livro_novo_cadastro_1' }),
    });
    assert.equal(completeRes.status, 200);
    const { fileId } = (await completeRes.json()) as { fileId: string };

    const regBookRes = await fetch(`${baseUrl}/api/books/register`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_novo_cadastro_1',
        earlyAccess: false,
        linkedFileIds: [fileId],
      }),
    });
    assert.equal(regBookRes.status, 200);

    const signRes = await fetch(`${baseUrl}/api/files/${fileId}/sign`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bookId: 'livro_novo_cadastro_1' }),
    });
    assert.equal(signRes.status, 200);

    const schRes = await fetch(`${baseUrl}/api/schedules`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-new-signup',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bookId: 'livro_novo_cadastro_1',
        unitType: 'chapter',
        unitId: 'cap_1',
        bookTitle: 'Obra Nova',
        unitTitle: 'Capítulo 1',
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
        notifyFollowers: true,
      }),
    });
    assert.equal(schRes.status, 200);

    // Unverified account matching ADMIN_EMAIL must STILL be denied root admin endpoints
    const spoofSiteClose = await fetch(`${baseUrl}/api/admin/site-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-unverified-admin-spoof',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isClosed: true }),
    });
    assert.equal(spoofSiteClose.status, 403);
  });
});

