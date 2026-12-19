"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { judge, newCard } = require("./server.js");

function testCardAndJudge() {
  const seenCards = new Set();
  for (let i = 0; i < 100; i++) {
    const card = newCard();
    assert.strictEqual(card.length, 25);
    assert.strictEqual(card[12], 0);
    assert.strictEqual(new Set(card).size, 25);
    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 5; r++) {
        const idx = r * 5 + c;
        if (idx === 12) continue;
        const v = card[idx];
        assert(v >= c * 15 + 1 && v <= c * 15 + 15, `Out of range at col ${c}: ${v}`);
      }
    }
    seenCards.add(card.join(","));
  }
  assert.strictEqual(seenCards.size, 100);

  const card = newCard();
  // Row 2 has free space at index 12: indices 10, 11, 12, 13, 14
  const row2Nums = [card[10], card[11], card[13], card[14]];
  const calledSet = new Set(row2Nums);
  const resValid = judge(card, [10, 11, 13, 14], calledSet, "rowcol");
  assert.strictEqual(resValid.valid, true);
  assert.deepStrictEqual(resValid.line, [10, 11, 12, 13, 14]);
  assert.deepStrictEqual(resValid.wrong, []);

  // Diagonal should NOT win in rowcol, SHOULD win in line
  const diagNums = [card[0], card[6], card[18], card[24]];
  const diagCalled = new Set(diagNums);
  assert.strictEqual(judge(card, [0, 6, 18, 24], diagCalled, "rowcol").valid, false);
  assert.strictEqual(judge(card, [0, 6, 18, 24], diagCalled, "line").valid, true);

  // Uncalled mark invalidates line and is flagged in wrong
  const partialCalled = new Set([card[10], card[11], card[13]]);
  const resBad = judge(card, [10, 11, 13, 14], partialCalled, "rowcol");
  assert.strictEqual(resBad.valid, false);
  assert.deepStrictEqual(resBad.wrong, [card[14]]);
  console.log("PASS: unit tests (cards & judge)");
}

function startServer(port, dataFile, hostKey) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "server.js")], {
      env: { ...process.env, PORT: String(port), DATA_FILE: dataFile, HOST_KEY: hostKey, NO_TUNNEL: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const onData = (d) => {
      out += String(d);
      if (out.includes("BINGO NIGHT IS RUNNING")) resolve(child);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!out.includes("BINGO NIGHT IS RUNNING")) reject(new Error(`Server exited early (${code}): ${out}`));
    });
  });
}

async function jsonReq(base, method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function runE2E() {
  const port = 3456 + Math.floor(Math.random() * 500);
  const hostKey = "testkey123";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bingo-test-"));
  const dataFile = path.join(tmpDir, "game-data.json");
  const base = `http://127.0.0.1:${port}`;

  let child = await startServer(port, dataFile, hostKey);
  try {
    // 1. Check HTML pages (no email field)
    const appHtml = await (await fetch(base + "/")).text();
    assert(!appHtml.includes('type="email"'), "Should not contain email input");
    const dispRes = await fetch(base + "/display");
    assert.strictEqual(dispRes.status, 200);

    // 2. Join 50 players concurrently
    const joins = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        jsonReq(base, "POST", "/api/join", { name: `Player ${i + 1}` })
      )
    );
    for (const j of joins) assert.strictEqual(j.status, 200);
    const tokens = joins.map((j) => j.data.token);
    assert.strictEqual(new Set(tokens).size, 50);

    // Fetch initial state for all 50 players
    const states = await Promise.all(
      tokens.map((t) => jsonReq(base, "GET", `/api/state?v=0&token=${t}&cid=${t.slice(0, 8)}`))
    );
    const cards = states.map((s) => {
      assert.strictEqual(s.status, 200);
      assert.strictEqual(s.data.round, 1);
      assert(s.data.me && s.data.me.card.length === 25);
      return s.data.me.card;
    });
    assert.strictEqual(new Set(cards.map((c) => c.join(","))).size, 50, "All 50 cards must be unique");

    let hostState = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
    assert.strictEqual(hostState.data.state.players.length, 50);
    assert.strictEqual(hostState.data.state.players.filter((p) => p.online).length, 50);

    // 3. Verify 50 simultaneous long-polls wake immediately on host call
    const longPolls = Promise.all(
      tokens.map((t, i) =>
        jsonReq(base, "GET", `/api/state?v=${states[i].data.v}&wait=1&token=${t}&cid=${t.slice(0, 8)}`)
      )
    );
    await new Promise((r) => setTimeout(r, 80));
    const callRes = await jsonReq(base, "POST", "/api/host/call", { key: hostKey, round: 1 });
    assert.strictEqual(callRes.status, 200);
    const wokeStates = await longPolls;
    for (const w of wokeStates) {
      assert.strictEqual(w.status, 200);
      assert.strictEqual(w.data.calls, 1);
    }

    // 4. Early invalid BINGO should NOT take #1 rank from a valid winner
    const earlyTap = await jsonReq(base, "POST", "/api/bingo", {
      token: tokens[0],
      round: 1,
      marks: [0, 1, 2, 3, 4],
    });
    assert.strictEqual(earlyTap.status, 200);
    assert.strictEqual(earlyTap.data.valid, false);
    assert.strictEqual(earlyTap.data.rank, null);

    // Call numbers until at least 2 players have a valid rowcol bingo
    const winnersFound = [];
    for (let step = 0; step < 75; step++) {
      hostState = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
      const calledSet = new Set(hostState.data.state.called);
      const ready = [];
      for (let i = 0; i < 50; i++) {
        const markIdx = cards[i].map((n, idx) => (n !== 0 && calledSet.has(n) ? idx : -1)).filter((x) => x >= 0);
        const j = judge(cards[i], markIdx, calledSet, "rowcol");
        if (j.valid) ready.push({ idx: i, marks: markIdx });
      }
      if (ready.length >= 2) {
        winnersFound.push(...ready);
        break;
      }
      const c = await jsonReq(base, "POST", "/api/host/call", { key: hostKey, round: 1 });
      assert.strictEqual(c.status, 200);
    }
    assert(winnersFound.length >= 2, "Expected at least 2 simultaneous winners during calls");

    const w1 = winnersFound[0];
    const w2 = winnersFound[1];
    const b1 = await jsonReq(base, "POST", "/api/bingo", { token: tokens[w1.idx], round: 1, marks: w1.marks });
    await new Promise((r) => setTimeout(r, 25));
    const b2 = await jsonReq(base, "POST", "/api/bingo", { token: tokens[w2.idx], round: 1, marks: w2.marks });

    assert.strictEqual(b1.data.valid, true);
    assert.strictEqual(b1.data.rank, 1, "First valid BINGO must be rank #1 even after earlier invalid tap");
    assert.strictEqual(b2.data.valid, true);
    assert.strictEqual(b2.data.rank, 2, "Second valid BINGO must be rank #2");

    // Calling while valid BINGO is pending must be blocked
    const blockedCall = await jsonReq(base, "POST", "/api/host/call", { key: hostKey, round: 1 });
    assert.strictEqual(blockedCall.status, 409);

    // Confirm winner #1
    hostState = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
    const firstValidClaim = hostState.data.state.claims.find((c) => c.valid && !c.rejected);
    const confirmRes = await jsonReq(base, "POST", "/api/host/confirm", {
      key: hostKey,
      round: 1,
      claimId: firstValidClaim.id,
    });
    assert.strictEqual(confirmRes.status, 200);

    // Verify Winners Log + Round 2 + new cards
    hostState = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
    assert.strictEqual(hostState.data.state.round, 2);
    assert.strictEqual(hostState.data.state.winners.length, 1);
    assert.strictEqual(hostState.data.state.winners[0].name, `Player ${w1.idx + 1}`);
    assert(hostState.data.state.winners[0].runnersUp.length >= 1, "Runner-up should be recorded");

    // Make a couple calls in Round 2 before testing restart persistence
    await jsonReq(base, "POST", "/api/host/call", { key: hostKey, round: 2 });
    await jsonReq(base, "POST", "/api/host/call", { key: hostKey, round: 2 });
    const round2PlayerState = await jsonReq(base, "GET", `/api/state?v=0&token=${tokens[0]}&cid=p0`);
    assert.strictEqual(round2PlayerState.data.round, 2);
    const savedCardR2 = round2PlayerState.data.me.card;

    // 5. Restart server and verify full state recovery
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    child = await startServer(port, dataFile, hostKey);

    const restoredHost = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
    assert.strictEqual(restoredHost.data.state.round, 2);
    assert.strictEqual(restoredHost.data.state.called.length, 2);
    assert.strictEqual(restoredHost.data.state.players.length, 50);
    assert.strictEqual(restoredHost.data.state.winners.length, 1);

    const restoredPlayer = await jsonReq(base, "GET", `/api/state?v=0&token=${tokens[0]}&cid=p0`);
    assert.deepStrictEqual(restoredPlayer.data.me.card, savedCardR2);

    // 6. Test reset-session
    const resetRes = await jsonReq(base, "POST", "/api/host/reset-session", { key: hostKey, round: 2 });
    assert.strictEqual(resetRes.status, 200);
    const afterReset = await jsonReq(base, "GET", `/api/state?v=0&key=${hostKey}&cid=host1`);
    assert.strictEqual(afterReset.data.state.round, 1);
    assert.strictEqual(afterReset.data.state.players.length, 0);
    assert.strictEqual(afterReset.data.state.winners.length, 0);

    console.log("PASS: 50-player E2E, long-poll, tie-breaker, winners log, restart recovery & reset");
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  testCardAndJudge();
  await runE2E();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
