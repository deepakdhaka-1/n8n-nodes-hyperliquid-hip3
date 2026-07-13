/**
 * test-all.js — Standalone test for ALL HyperliquidHip3 commands
 *
 * WALLET SETUP (unified account):
 *   WALLET_ADDRESS     = master wallet (holds $4.26 USDC in SPOT)
 *   API_WALLET_ADDRESS = approved agent wallet (can sign trades for master)
 *   API_SECRET         = private key of the AGENT wallet
 *
 * HIP-3 uses unified balance — spot USDC is the margin for HIP-3 DEX trading.
 * The agent wallet IS approved (verified via extraAgents API).
 *
 * Usage: node test-all.js
 */

const fs = require('fs');
const path = require('path');

// ── Load .env ────────────────────────────────────────────────────────────────
const envVars = {};
fs.readFileSync(path.join(__dirname, '.env'), 'utf8')
    .split(/\r?\n/)
    .forEach(l => { const m = l.match(/^([^=]+)=(.*)$/); if (m) envVars[m[1].trim()] = m[2].trim(); });

const PRIVATE_KEY = envVars.API_SECRET;           // Agent wallet private key
const MASTER_ADDRESS = envVars.WALLET_ADDRESS;        // Master wallet (0x10c235...)
const AGENT_ADDRESS = envVars.API_WALLET_ADDRESS;    // Agent wallet (0x327A55...)
const DEX_NAME = 'xyz';                         // Confirmed HIP-3 DEX
const IS_MAINNET = true;

const { HyperliquidHip3Client } = require('./dist/nodes/HyperliquidHip3/transport/hyperliquidHip3Client');

// Agent signs on behalf of master (walletType = 'agent')
const client = new HyperliquidHip3Client(
    PRIVATE_KEY,
    DEX_NAME,
    IS_MAINNET,
    MASTER_ADDRESS,  // masterAddress — queries & trades as master wallet
);

// ── Pretty print helpers ────────────────────────────────────────────────────
let passCount = 0, failCount = 0;

const pass = (name, data) => {
    passCount++;
    console.log(`\n✅ [PASS] ${name}`);
    const str = JSON.stringify(data, null, 2);
    console.log(str.length > 700 ? str.slice(0, 700) + '\n  ...(truncated)' : str);
};

const fail = (name, err) => {
    failCount++;
    console.log(`\n❌ [FAIL] ${name}`);
    console.log('   Error:', err?.message || err);
};

const info = (msg) => console.log(`\n   ℹ️  ${msg}`);

async function run(label, fn) {
    try { const r = await fn(); pass(label, r); return r; }
    catch (e) { fail(label, e); return null; }
}

// ── MAIN ─────────────────────────────────────────────────────────────────────
(async () => {
    console.log('═══════════════════════════════════════════════════════════════');
    console.log(' Hyperliquid HIP-3 — Full Command Test');
    console.log(` DEX      : ${DEX_NAME}  |  Network: ${IS_MAINNET ? 'Mainnet' : 'Testnet'}`);
    console.log(` Master   : ${MASTER_ADDRESS}`);
    console.log(` Agent    : ${AGENT_ADDRESS}  (approved ✅)`);
    console.log(` Signing  : ${client.signerAddress}`);
    console.log('═══════════════════════════════════════════════════════════════');

    // ── ACCOUNT ───────────────────────────────────────────────────────────────
    console.log('\n━━━━ ACCOUNT ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    const state = await run('getClearinghouseState (perp balance + positions)', () =>
        client.getClearinghouseState()
    );
    if (state) {
        info(`accountValue: ${state.marginSummary?.accountValue} | withdrawable: ${state.withdrawable}`);
        info(`Open positions: ${state.assetPositions?.filter(p => parseFloat(p.position.szi) !== 0).length}`);
    }

    // Spot balance (where the $4.26 USDC lives)
    await run('spotClearinghouseState (USDC spot balance)', async () => {
        const r = await fetch('https://api.hyperliquid.xyz/info', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'spotClearinghouseState', user: MASTER_ADDRESS }),
        });
        const d = await r.json();
        return { nonZeroBalances: d.balances.filter(b => parseFloat(b.total) > 0) };
    });

    await run('getUserFees', () => client.getUserFees());

    const fundingStart = Date.now() - 7 * 86400_000;
    await run('getUserFunding (last 7 days)', () => client.getUserFunding(fundingStart));

    // ── MARKET DATA ───────────────────────────────────────────────────────────
    console.log('\n━━━━ MARKET DATA ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    const meta = await run('getMeta (DEX asset list)', () => client.getMeta());

    let firstSymbol = null, assetIdx = null, rawAssetIdx = null;
    const HIP3_OFFSET = 110000;

    if (meta?.universe?.length > 0) {
        const raw = meta.universe[0].name; // e.g. "xyz:XYZ100"
        firstSymbol = raw.includes(':') ? raw.split(':')[1] : raw;
        assetIdx = HIP3_OFFSET + 0;   // first asset order index = 110000
        rawAssetIdx = 0;              // raw DEX position index for leverage/margin ops
        info(`First DEX asset: ${raw} → symbol: ${firstSymbol} → assetIdx: ${assetIdx}`);
        info(`All assets: ${meta.universe.map(a => a.name).join(', ')}`);
    }

    await run('getMetaAndAssetCtxs (mark price + OI + funding)', () => client.getMetaAndAssetCtxs());

    const mids = await run('getAllMids (all mid prices on DEX)', () => client.getAllMids());

    if (firstSymbol) {
        const coin = client.formatCoin(firstSymbol);
        const price = mids ? parseFloat(mids[coin]) : null;

        await run(`getAssetPrice (${coin})`, async () => {
            const m = await client.getAllMids();
            return { asset: coin, price: m[coin] ?? null };
        });

        await run(`getOrderBook L2 (${coin})`, () => client.info({ type: 'l2Book', coin }));

        await run(`getRecentTrades (${coin})`, () => client.getRecentTrades(coin));

        const now = Date.now();
        await run(`getCandleSnapshot 1h (${coin}, last hour)`, () =>
            client.getCandleSnapshot(coin, '1h', now - 3600_000, now)
        );

        await run(`getFundingHistory 24h (${coin})`, () =>
            client.getFundingHistory(coin, now - 86400_000)
        );

        info(`Current ${coin} mid price: $${price}`);
    }

    await run('getPredictedFundings', () => client.getPredictedFundings());
    await run('getPerpDexs (list all HIP-3 DEXes)', () => client.getPerpDexs());
    await run('getPerpDexLimits', () => client.getPerpDexLimits());

    // ── ORDERS — READ ────────────────────────────────────────────────────────
    console.log('\n━━━━ ORDERS — READ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    const openOrders = await run('getOpenOrders', () => client.getOpenOrders());
    info(`Open orders count: ${openOrders?.length ?? 0}`);

    await run('getUserFills (fill history)', () => client.getUserFills());
    await run('getHistoricalOrders', () => client.getHistoricalOrders());

    if (openOrders?.length > 0) {
        const oid = openOrders[0].oid;
        await run(`getOrderStatus (oid=${oid})`, () => client.getOrderStatus(oid));
    } else {
        info('No open orders — getOrderStatus skipped (needs an OID)');
    }

    // ── POSITIONS — READ ────────────────────────────────────────────────────
    console.log('\n━━━━ POSITIONS ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    const openPositions = state?.assetPositions?.filter(p => parseFloat(p.position.szi) !== 0) ?? [];
    info(`Open HIP-3 positions: ${openPositions.length}`);
    if (openPositions.length > 0) {
        console.log(JSON.stringify(openPositions, null, 2).slice(0, 500));
    }

    // ── WRITE OPERATIONS ─────────────────────────────────────────────────────
    console.log('\n━━━━ WRITE OPERATIONS ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    info('Agent is approved ✅. USDC is in spot wallet ($4.26). HIP-3 uses unified balance.');

    if (!firstSymbol || !mids) {
        info('No asset/price data — skipping write tests');
    } else {
        const coin = client.formatCoin(firstSymbol);
        const midPrice = parseFloat(mids[coin]);
        const fmt = v => parseFloat(v.toPrecision(5)).toString();

        // ── 1. updateLeverage (set to 20x first so we can place $10+ orders with $4.26 margin) ──
        const maxLev = meta.universe[0]?.maxLeverage || 5;
        const testLev = Math.min(20, maxLev); // Use at least 20x
        await run(`updateLeverage (${coin}, isolated, ${testLev}x)`, () =>
            client.exchange({
                type: 'updateLeverage',
                asset: rawAssetIdx,  // raw DEX position (0), NOT 110000+offset
                isCross: false,
                leverage: testLev,
            })
        );

        // ── 2. Calculate dynamic size for GTC orders ───────────────────────────
        // Min perpetual notional = 10 USDC. We'll target ~12 USDC notional.
        const targetNotional = 12.0;

        // Buy Far Bid (50% below mid)
        const farBid = parseFloat((midPrice * 0.50).toPrecision(5));
        const szDecimals = meta.universe[0]?.szDecimals ?? 4;
        const buySize = (targetNotional / farBid).toFixed(szDecimals);

        info(`${coin} mid: $${midPrice} | Place BUY @ $${farBid} | size: ${buySize} (notional: $${(farBid * parseFloat(buySize)).toFixed(2)})`);

        // ── Place limit BUY ────────────────────────────────────────────────────
        let placedOid = null;
        const limitResult = await run(
            `placeLimitOrder BUY ${buySize} ${coin} @ $${farBid} GTC (far-OTM, safe)`,
            () => client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: true,
                    p: fmt(farBid),
                    s: buySize,
                    r: false,
                    t: { limit: { tif: 'Gtc' } },
                }],
                grouping: 'na',
            })
        );

        if (limitResult?.response?.data?.statuses?.[0]?.resting?.oid) {
            placedOid = limitResult.response.data.statuses[0].resting.oid;
            info(`Placed order OID: ${placedOid}`);
        } else if (limitResult?.response?.data?.statuses?.[0]?.error) {
            info(`Order error: ${limitResult.response.data.statuses[0].error}`);
        }

        // ── getOrderStatus ─────────────────────────────────────────────────────
        if (placedOid) {
            await run(`getOrderStatus (oid=${placedOid})`, () => client.getOrderStatus(placedOid));
        }

        // ── modifyOrder ────────────────────────────────────────────────────────
        if (placedOid) {
            const newPrice = parseFloat((farBid * 0.99).toPrecision(5));
            await run(`modifyOrder (oid=${placedOid} → new price $${newPrice})`,
                () => client.exchange({
                    type: 'modify',
                    oid: placedOid,
                    order: {
                        a: assetIdx,
                        b: true,
                        p: fmt(newPrice),
                        s: buySize,
                        r: false,
                        t: { limit: { tif: 'Gtc' } },
                    },
                })
            );
        }

        // ── cancelOrder by OID ─────────────────────────────────────────────────
        if (placedOid) {
            await run(`cancelOrder (oid=${placedOid})`, () =>
                client.exchange({ type: 'cancel', cancels: [{ a: assetIdx, o: placedOid }] })
            );
        }

        // ── cancelAll ──────────────────────────────────────────────────────────
        await run('cancelAll (any remaining orders on DEX)', async () => {
            const orders = await client.getOpenOrders();
            if (orders.length === 0) return { message: `No open orders on DEX "${DEX_NAME}"` };
            const cancels = orders.map(o => {
                const pos = meta.universe.findIndex(a => a.name.toUpperCase() === o.coin.toUpperCase());
                return { a: HIP3_OFFSET + pos, o: o.oid };
            });
            return client.exchange({ type: 'cancel', cancels });
        });

        // ── scheduleCancel ─────────────────────────────────────────────────────
        // Note: scheduleCancel SET works via agent; CLEAR ("time=null") requires main wallet
        const cancelAt = Date.now() + 3600_000; // +1 hour
        await run(`scheduleCancel SET (+1h = ${cancelAt})`, () =>
            client.exchange({ type: 'scheduleCancel', time: cancelAt })
        );
        info('scheduleCancel CLEAR skipped — requires main wallet signature, not supported via agent wallet');

        // ── 3. TP (Take Profit) Order ──────────────────────────────────────────
        let tpOid = null;
        const tpPrice = Math.round(midPrice * 1.10); // 10% above mid
        const tpOrderRes = await run(`placeTakeProfit SELL ${buySize} ${coin} @ trigger $${tpPrice}`, () =>
            client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: false,
                    p: tpPrice.toString(),
                    s: buySize,
                    r: true,
                    t: {
                        trigger: {
                            isMarket: true,
                            triggerPx: tpPrice.toString(),
                            tpsl: 'tp',
                        }
                    }
                }],
                grouping: 'na',
            })
        );
        if (tpOrderRes?.response?.data?.statuses?.[0]?.resting?.oid) {
            tpOid = tpOrderRes.response.data.statuses[0].resting.oid;
        }

        // ── 4. SL (Stop Loss) Order ────────────────────────────────────────────
        let slOid = null;
        const slPrice = Math.round(midPrice * 0.90); // 10% below mid
        const slOrderRes = await run(`placeStopLoss SELL ${buySize} ${coin} @ trigger $${slPrice}`, () =>
            client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: false,
                    p: slPrice.toString(),
                    s: buySize,
                    r: true,
                    t: {
                        trigger: {
                            isMarket: true,
                            triggerPx: slPrice.toString(),
                            tpsl: 'sl',
                        }
                    }
                }],
                grouping: 'na',
            })
        );
        if (slOrderRes?.response?.data?.statuses?.[0]?.resting?.oid) {
            slOid = slOrderRes.response.data.statuses[0].resting.oid;
        }

        // Cancel the TP and SL orders if they were placed
        if (tpOid) {
            await run(`cancelTakeProfit (oid=${tpOid})`, () =>
                client.exchange({ type: 'cancel', cancels: [{ a: assetIdx, o: tpOid }] })
            );
        }
        if (slOid) {
            await run(`cancelStopLoss (oid=${slOid})`, () =>
                client.exchange({ type: 'cancel', cancels: [{ a: assetIdx, o: slOid }] })
            );
        }

        // ── 5. Market Orders (TIF: IOC) ────────────────────────────────────────
        // We do a small Market BUY, and immediately close it with Market SELL
        const mktBuyPrice = Math.round(midPrice * 1.05); // 5% above mid
        const mktBuyRes = await run(`placeMarketOrder BUY ${buySize} ${coin} @ limit $${mktBuyPrice}`, () =>
            client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: true,
                    p: mktBuyPrice.toString(),
                    s: buySize,
                    r: false,
                    t: { limit: { tif: 'Ioc' } } // Market Order
                }],
                grouping: 'na',
            })
        );

        // Wait 500ms
        await new Promise(r => setTimeout(r, 500));

        const mktSellPrice = Math.round(midPrice * 0.95); // 5% below mid
        await run(`placeMarketOrder SELL ${buySize} ${coin} @ limit $${mktSellPrice} (Close Position)`, () =>
            client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: false,
                    p: mktSellPrice.toString(),
                    s: buySize,
                    r: true,
                    t: { limit: { tif: 'Ioc' } }
                }],
                grouping: 'na',
            })
        );

        // ── Place SELL limit for testing cancelByCloid ─────────────────────────
        // Sell Far Ask (50% above mid).
        const farAsk = parseFloat((midPrice * 1.50).toPrecision(5));
        const sellSize = (targetNotional / farAsk).toFixed(szDecimals);
        const cloidHex = '0x' + Array.from({ length: 32 }, () =>
            Math.floor(Math.random() * 16).toString(16)).join('');

        info(`${coin} mid: $${midPrice} | Place SELL @ $${farAsk} | size: ${sellSize} (notional: $${(farAsk * parseFloat(sellSize)).toFixed(2)}) | cloid: ${cloidHex}`);

        const sellResult = await run(`placeLimitOrder SELL ${sellSize} ${coin} @ $${farAsk} with cloid`, () =>
            client.exchange({
                type: 'order',
                orders: [{
                    a: assetIdx,
                    b: false,
                    p: fmt(farAsk),
                    s: sellSize,
                    r: false,
                    t: { limit: { tif: 'Gtc' } },
                    c: cloidHex,
                }],
                grouping: 'na',
            })
        );

        if (sellResult?.response?.data?.statuses?.[0]?.resting !== undefined ||
            sellResult?.response?.data?.statuses?.[0]?.error !== undefined) {
            await run(`cancelByCloid (cloid=${cloidHex})`, () =>
                client.exchange({
                    type: 'cancelByCloid',
                    cancels: [{ asset: assetIdx, cloid: cloidHex }],
                })
            );
        }
    }

    // ━━━━ SUMMARY ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log(` RESULTS: ✅ ${passCount} PASSED  |  ❌ ${failCount} FAILED`);
    console.log('═══════════════════════════════════════════════════════════════\n');
    process.exit(0);
})();
