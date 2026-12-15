// SPDX-License-Identifier: MIT
// Early-Organic Cushion Sprint: deterministic bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Sizing (CPPI cushion): main stakes come from cushion = equity - floor, floor = floorFrac x capital
// + ratchet x (equity high - capital). Stake = min(mult x cushion / maxOpen, posCap x equity), bought at
// <=0.99% of real reserve per batch, re-targeted while the runner climbs (top-up). No new risk under
// eqFloor SOL equity. Per-coin reserve stop, loss streak halves multiplier, open cost <= expCap x equity.
//
// Entry families (causal, event stream only):
//   R runner: first cross of entryR SOL at age ageMinR..ageMaxR, breadth + top-3 caps.
//   C confirm: first cross of confC within ageMaxC, held toward completion (stop, stall).
//   L late: first cross of lvlL at age ageMinL..ageMaxL with 30-slot inflow, tight top-3.
//   re second wind: one re-entry of an R coin that left before its first ladder step.
//   E NEW early-organic: first cross of eLvl SOL at age <= eAgeMax (before the R window opens),
//     breadth >= eBuyers, top-3 <= eTop3, cumulative sell/buy SOL ratio <= eSellRatio and creator
//     cumulative sells <= eCreatorSell SOL. Own side slot (maxE), never blocks R/L/C, risks profit
//     only: stake <= eRisk x (equity - eqFloor). Cell study rebuild6: early crossers are ~flat
//     ex-top3 on dev, so E is sized as a profit-only option on the forward window, not a main book.
// Exits R/L/E: stop stopFrac under entry reserve, wait waitR for ladder1, scale ladderFrac at
// ladder1/ladder2, trail trailR above trailArmR; completion closes at final price.
// Guardrail probes: tiny round trips on distinct young coins. No clock/env/network/files/randomness.

export interface Params {
  floorFrac: number; ratchet: number; mult: number; posCap: number; expCap: number; maxOpen: number;
  streak: number; stopFrac: number; eqFloor: number;
  entryR: number; ageMinR: number; ageMaxR: number; minBuyersR: number; maxTop3R: number; waitR: number;
  trailArmR: number; trailR: number; ladder1: number; ladder2: number; ladderFrac: number;
  topUp: number; topMaxR: number;
  confC: number; ageMaxC: number; minBuyersC: number; maxTop3C: number; addMaxC: number; stopC: number; stallC: number;
  reR: number; reWin: number; reF30: number;
  lvlL: number; hiL: number; ageMinL: number; ageMaxL: number; minBuyersL: number; maxTop3L: number; flowL: number; capL: number;
  eLvl: number; eAgeMax: number; eBuyers: number; eTop3: number; eSellRatio: number; eCreatorSell: number;
  wE: number; capE: number; maxE: number; eRisk: number;
  probes: number; probeLamports: number; probeHold: number;
}

export const DEFAULTS: Params = {
  floorFrac: 0.6, ratchet: 0.6, mult: 8, posCap: 0.8, expCap: 0.9, maxOpen: 1,
  streak: 3, stopFrac: 0.3, eqFloor: 9.5,
  entryR: 30, ageMinR: 16, ageMaxR: 60, minBuyersR: 15, maxTop3R: 0.5, waitR: 300,
  trailArmR: 60, trailR: 0.35, ladder1: 55, ladder2: 75, ladderFrac: 0.33,
  topUp: 1, topMaxR: 55,
  confC: 38, ageMaxC: 120, minBuyersC: 20, maxTop3C: 0.3, addMaxC: 75, stopC: 0.15, stallC: 150,
  reR: 35, reWin: 600, reF30: 3,
  lvlL: 42, hiL: 55, ageMinL: 61, ageMaxL: 600, minBuyersL: 15, maxTop3L: 0.25, flowL: 8, capL: 0.4,
  eLvl: 30, eAgeMax: 15, eBuyers: 30, eTop3: 0.5, eSellRatio: 0.5, eCreatorSell: 0.5,
  wE: 0.5, capE: 0.4, maxE: 1, eRisk: 0.25,
  probes: 24, probeLamports: 10_200_000, probeHold: 6,
};

const TOKENS_FOR_SALE = 793_100_000_000_000;
const VT_AT_COMPLETE = 279_900_000_000_000;
const MIN_ORDER = 10_000_000;
const MAX_POS = 5;

type Fam = 'R' | 'C' | 'L' | 'E' | 'P';

interface Coin {
  create: number; creator: string; rq: number; maxRq: number; vt: number; complete: boolean;
  holders: Map<string, number>; buyers: Set<string>;
  buySol: number; sellSol: number; creatorSellSol: number;
  fs: number[]; fq: number[];
  seenR: boolean; seenC: boolean; seenL: boolean; seenE: boolean; reUntil: number;
}

interface Pos {
  fam: Fam; entryRq: number; peak: number; peakSlot: number; openSlot: number;
  target: number; spent: number; step: number; exiting: boolean; busyUntil: number;
}

export class Strategy {
  p: Params;
  tx: number;
  start: number;
  peakEq: number;
  losses = 0;
  seq = 0;
  coins = new Map<string, Coin>();
  pos = new Map<string, Pos>();
  probed = new Set<string>();

  constructor(hello: any, params: Partial<Params> = {}) {
    this.p = { ...DEFAULTS, ...params };
    this.tx = Number(hello.fees.base_fee_lamports) + Number(hello.fees.priority_fee_lamports);
    this.start = Number(hello.capital.lamports);
    this.peakEq = this.start;
  }

  private ingest(events: any[]): void {
    for (const e of events) {
      if (e.event === 'CreateEvent') {
        this.coins.set(e.mint, { create: e.slot, creator: e.creator ?? e.user, rq: 0, maxRq: 0,
          vt: Number(e.virtual_token_reserves), complete: false, holders: new Map(), buyers: new Set(),
          buySol: 0, sellSol: 0, creatorSellSol: 0, fs: [], fq: [],
          seenR: false, seenC: false, seenL: false, seenE: false, reUntil: -1 });
        continue;
      }
      const c = this.coins.get(e.mint);
      if (!c) continue;
      if (e.event === 'CompleteEvent') { c.complete = true; continue; }
      if (e.event !== 'TradeEvent') continue;
      const tok = Number(e.token_amount), sol = Number(e.sol_amount ?? 0) / 1e9;
      if (e.is_buy) { c.buyers.add(e.user); c.buySol += sol; }
      else { c.sellSol += sol; if (e.user === c.creator) c.creatorSellSol += sol; }
      c.holders.set(e.user, (c.holders.get(e.user) ?? 0) + (e.is_buy ? tok : -tok));
      const prev = c.rq;
      c.rq = Number(e.real_quote_reserves); c.vt = Number(e.virtual_token_reserves);
      if (c.rq > c.maxRq) c.maxRq = c.rq;
      c.fs.push(e.slot); c.fq.push((c.rq - prev) / 1e9);
    }
  }

  private top3(c: Coin): number {
    const sold = TOKENS_FOR_SALE - (c.vt - VT_AT_COMPLETE);
    if (sold <= 0) return 1;
    let a = 0, b = 0, d = 0;
    for (const v of c.holders.values()) {
      if (v > a) { d = b; b = a; a = v; } else if (v > b) { d = b; b = v; } else if (v > d) d = v;
    }
    return (a + b + d) / sold;
  }

  private flow(c: Coin, slot: number, w: number): number {
    let s = 0;
    for (let i = c.fs.length - 1; i >= 0 && c.fs[i] > slot - w; i--) s += c.fq[i];
    return s;
  }

  // E signal: early-organic first cross before the R window, clean flow (few sells, creator not exiting)
  private early(c: Coin, slot: number): boolean {
    const p = this.p, rq = c.rq / 1e9, age = slot - c.create;
    if (age > p.eAgeMax || rq < p.eLvl) return false;
    if (c.buyers.size < p.eBuyers) return false;
    if (c.buySol > 0 && c.sellSol / c.buySol > p.eSellRatio) return false;
    if (c.creatorSellSol > p.eCreatorSell) return false;
    return this.top3(c) <= p.eTop3;
  }

  onBatch(batch: any): any[] {
    this.ingest(batch.events);
    const p = this.p;
    const slot: number = batch.slot;
    let cash = Number(batch.account.cash_lamports) - 4 * this.tx;
    const held = new Map<string, number>();
    for (const x of batch.account.positions) held.set(x.mint, Number(x.token_amount));
    const marks = new Map<string, any>();
    for (const k of batch.marks) marks.set(k.mint, k);

    for (const [mint, ps] of this.pos) {
      if (held.has(mint) || !(ps.exiting || slot > ps.openSlot + 4)) continue;
      if (ps.fam !== 'P') {
        const c = this.coins.get(mint)!;
        if (ps.step === 0 && c.rq / 1e9 < ps.entryRq) this.losses++; else this.losses = 0;
      }
      this.pos.delete(mint);
    }
    let equity = cash, openCost = 0;
    for (const [mint, t] of held) {
      const k = marks.get(mint);
      if (!k) continue;
      const vq = Number(k.virtual_quote_reserves), vt = Number(k.virtual_token_reserves);
      equity += ((t * vq) / (vt + t)) * 0.9875;
    }
    for (const ps of this.pos.values()) if (ps.fam !== 'P') openCost += ps.spent;
    if (equity > this.peakEq) this.peakEq = equity;
    const floor = p.floorFrac * this.start + Math.max(0, p.ratchet * (this.peakEq - this.start));
    const cushion = Math.max(0, equity - floor);
    const halted = p.eqFloor > 0 && equity < p.eqFloor * 1e9;
    const mult = this.losses >= p.streak ? p.mult / 2 : p.mult;

    const orders: any[] = [];
    const sell = (mint: string, tokens: number) => {
      orders.push({ side: 'sell', client_id: 'e' + (this.seq++).toString(36), mint, token_amount: String(Math.floor(tokens)), max_slippage_bps: 10_000 });
    };
    const buy = (mint: string, amt: number) => {
      orders.push({ side: 'buy', client_id: 'e' + (this.seq++).toString(36), mint, quote_lamports: String(Math.floor(amt)), max_slippage_bps: 2_000 });
      cash -= Math.floor(amt) + this.tx;
    };
    const capOf = (mint: string, c: Coin) => {
      const k = marks.get(mint);
      return Math.floor((k ? Number(k.real_quote_reserves) : c.rq) * 0.0099);
    };
    const expRoom = () => p.expCap * equity - openCost;
    const eBudget = Math.max(0, p.eRisk * (equity - p.eqFloor * 1e9));
    const famCap = (f: Fam) => (f === 'L' ? p.capL * equity : f === 'E' ? Math.min(p.capE * equity, eBudget) : Infinity);

    for (const [mint, t] of held) if (!this.pos.has(mint) && t > 0) sell(mint, t);

    let mains = 0, sides = 0;
    for (const [mint, ps] of this.pos) {
      const c = this.coins.get(mint)!;
      const t = held.get(mint) ?? 0;
      if (ps.fam === 'E') sides++; else if (ps.fam !== 'P') mains++;
      if (ps.exiting) { if (t > 0) sell(mint, t); continue; }
      const rq = c.rq / 1e9;
      if (rq > ps.peak) { ps.peak = rq; ps.peakSlot = slot; }
      if (ps.fam === 'P') {
        if (t > 0 && slot - ps.openSlot >= p.probeHold) { ps.exiting = true; sell(mint, t); }
        continue;
      }
      if (ps.fam === 'C') {
        if (rq < ps.entryRq * (1 - p.stopC) || slot - ps.peakSlot > p.stallC) { ps.exiting = true; if (t > 0) sell(mint, t); continue; }
        if (ps.spent < ps.target && rq <= p.addMaxC) {
          const amt = Math.min(capOf(mint, c), ps.target - ps.spent, cash, expRoom());
          if (amt >= MIN_ORDER) { buy(mint, amt); ps.spent += amt; openCost += amt; }
        }
        continue;
      }
      let exit = rq < ps.entryRq * (1 - p.stopFrac);
      if (ps.peak >= p.trailArmR && rq < ps.peak * (1 - p.trailR)) exit = true;
      if (ps.step === 0 && slot - ps.openSlot > p.waitR && ps.peak < p.ladder1) exit = true;
      if (exit) {
        ps.exiting = true;
        if (p.reR > 0 && ps.fam === 'R' && ps.step === 0 && c.reUntil < 0) c.reUntil = slot + p.reWin;
        if (t > 0) sell(mint, t);
        continue;
      }
      const lv = ps.step === 0 ? p.ladder1 : ps.step === 1 ? p.ladder2 : Infinity;
      if (rq >= lv && slot >= ps.busyUntil && t > 0) {
        sell(mint, t * p.ladderFrac); ps.step++; ps.busyUntil = slot + 3; ps.target = 0; continue;
      }
      if (p.topUp > 0 && ps.fam !== 'E' && ps.step === 0 && rq <= p.topMaxR && !halted) {
        const t2 = Math.floor(Math.min((p.topUp * mult * cushion) / p.maxOpen, p.posCap * equity, famCap(ps.fam)));
        if (t2 > ps.target) ps.target = t2;
      }
      if (ps.spent < ps.target && rq <= p.ladder1 && !halted) {
        const amt = Math.min(capOf(mint, c), ps.target - ps.spent, cash, expRoom());
        if (amt >= MIN_ORDER) { buy(mint, amt); ps.spent += amt; openCost += amt; }
      }
    }

    const touched: string[] = [];
    for (const e of batch.events) if (e.event === 'TradeEvent' && touched[touched.length - 1] !== e.mint) touched.push(e.mint);
    for (const mint of touched) {
      const c = this.coins.get(mint);
      if (!c || c.complete) continue;
      // E seed converts to a main C position on the confirm cross instead of blocking it
      const heldPos = this.pos.get(mint);
      if (heldPos) {
        if (heldPos.fam === 'E' && !heldPos.exiting && mains < p.maxOpen && !c.seenC && c.rq / 1e9 >= p.confC) {
          c.seenC = true;
          const age = slot - c.create;
          if (age <= p.ageMaxC && c.rq / 1e9 <= p.addMaxC && c.buyers.size >= p.minBuyersC && this.top3(c) <= p.maxTop3C) {
            heldPos.fam = 'C';
            heldPos.target = Math.floor(Math.min((mult * cushion) / p.maxOpen, p.posCap * equity));
            mains++; sides--;
          }
        }
        continue;
      }
      if (halted || this.pos.size >= MAX_POS) break;
      const mainOk = mains < p.maxOpen;
      if (!mainOk && sides >= p.maxE) break;
      const rq = c.rq / 1e9, age = slot - c.create;
      let fam: Fam | null = null;
      if (!mainOk) {
        if (!c.seenE && rq >= p.eLvl) { c.seenE = true; if (this.early(c, slot)) fam = 'E'; }
        if (fam === null) continue;
      }
      if (fam === null && p.confC > 0 && !c.seenC && rq >= p.confC) {
        c.seenC = true;
        if (age <= p.ageMaxC && rq <= p.addMaxC && c.buyers.size >= p.minBuyersC && this.top3(c) <= p.maxTop3C) fam = 'C';
      }
      if (fam === null && !c.seenR && rq >= p.entryR) {
        c.seenR = true;
        if (age >= p.ageMinR && age <= p.ageMaxR && c.buyers.size >= p.minBuyersR && this.top3(c) <= p.maxTop3R) fam = 'R';
      }
      if (fam === null && p.reR > 0 && c.reUntil > 0 && slot <= c.reUntil && rq >= p.reR && rq <= p.ladder1
        && this.flow(c, slot, 30) >= p.reF30 && this.top3(c) <= p.maxTop3R) {
        c.reUntil = 0;
        fam = 'R';
      }
      if (p.lvlL > 0 && !c.seenL && rq >= p.lvlL) {
        c.seenL = true;
        if (fam === null && age >= p.ageMinL && age <= p.ageMaxL && rq <= p.hiL && c.buyers.size >= p.minBuyersL
          && this.top3(c) <= p.maxTop3L && this.flow(c, slot, 30) >= p.flowL) fam = 'L';
      }
      if (fam === null && !c.seenE && rq >= p.eLvl) {
        c.seenE = true;
        if (this.early(c, slot) && sides < p.maxE) fam = 'E';
      }
      if (fam === null) continue;
      const w = fam === 'E' ? p.wE : 1;
      const target = Math.floor(Math.min((mult * cushion * w) / p.maxOpen, p.posCap * equity, famCap(fam)));
      const amt = Math.min(capOf(mint, c), target, cash, expRoom());
      if (amt < MIN_ORDER) continue;
      buy(mint, amt);
      this.pos.set(mint, { fam, entryRq: rq, peak: rq, peakSlot: slot, openSlot: slot, target, spent: amt, step: 0, exiting: false, busyUntil: 0 });
      openCost += amt;
      if (fam === 'E') sides++; else mains++;
    }

    if (this.probed.size < p.probes) {
      let open = 0;
      for (const ps of this.pos.values()) if (ps.fam === 'P') open++;
      for (const mint of touched) {
        if (open >= 1 || this.pos.size >= MAX_POS - Math.max(0, p.maxOpen - mains)) break;
        const c = this.coins.get(mint);
        if (!c || c.complete || this.probed.has(mint) || this.pos.has(mint)) continue;
        if (c.rq * 0.0099 < p.probeLamports || c.rq > 20e9) continue;
        if (cash < p.probeLamports) break;
        this.probed.add(mint);
        buy(mint, p.probeLamports);
        this.pos.set(mint, { fam: 'P', entryRq: c.rq / 1e9, peak: 0, peakSlot: slot, openSlot: slot, target: 0, spent: p.probeLamports, step: 0, exiting: false, busyUntil: 0 });
        open++;
      }
    }
    return orders.slice(0, 16);
  }
}
