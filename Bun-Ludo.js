#!/usr/bin/env bun
// ludo.js — Single-File Cross-Platform All-in-One Ludo on Bun (Windows 10/11, Linux, macOS)
// Built-in Bun Networking: Bun.serve (perMessageDeflate + Ping/Pong), Bun.udpSocket (STUN + UPnP), bunx + Cloudflare + SSH fallbacks.
// Supports: 2 to 8 Players, 2v2 / 3v3 / 4v4 Teams, Classic / Quick / Master / Chaos, Safe Pairs, Lucky Re-Roll, Full Podium, QR + 4-Digit Host PIN.
// Run: bun run ludo.js [--port 3001] [--lan-only] [--public-url https://...] [--tunnel-token ...] [--no-open]

import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import dns from "node:dns/promises";

// ============================================================================
// 1. SHARED 2-TO-8 PLAYER LUDO ENGINE + TACTICAL AI
// ============================================================================
function createLudoEngine() {
  const COLORS = ["red", "green", "yellow", "blue", "purple", "orange", "cyan", "pink"];
  const COLOR_NAMES = {
    red: "Red", green: "Green", yellow: "Yellow", blue: "Blue",
    purple: "Purple", orange: "Orange", cyan: "Cyan", pink: "Pink",
  };
  const COLOR_HEX = {
    red: "#ef4444", green: "#22c55e", yellow: "#eab308", blue: "#3b82f6",
    purple: "#a855f7", orange: "#f97316", cyan: "#06b6d4", pink: "#ec4899",
  };

  const HOME_COL_BASE = 200;
  const HOME_GOAL = 205;

  const TRACK_COORDS_4 = [
    [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
    [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
    [0, 7], [0, 8],
    [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
    [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
    [7, 14], [8, 14],
    [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
    [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
    [14, 7], [14, 6],
    [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
    [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
    [7, 0], [6, 0],
  ];

  const HOME_STRETCH_COORDS_4 = {
    red: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
    green: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
    yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
    blue: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  };

  function getArmIndex(color) { return COLORS.indexOf(color); }
  function getStartTile(color) { return getArmIndex(color) * 13; }
  function getTrackLen(boardArms) { return boardArms * 13; }
  function getHomeEntryStep(boardArms) { return boardArms * 13 - 2; }

  function getGlobalTile(state, color, progress) {
    const trackLen = getTrackLen(state.boardArms);
    if (progress < 0 || progress >= trackLen) return -1;
    return (getStartTile(color) + progress) % trackLen;
  }

  function isStartTile(boardArms, tile) { return tile >= 0 && tile < boardArms * 13 && tile % 13 === 0; }
  function isStarTile(boardArms, tile) { return tile >= 0 && tile < boardArms * 13 && tile % 13 === 8; }

  function isTileSafe(state, globalTile) {
    if (globalTile < 0) return false;
    if (state.safeStars) return isStartTile(state.boardArms, globalTile) || isStarTile(state.boardArms, globalTile);
    return isStartTile(state.boardArms, globalTile);
  }

  function getTeamOf(state, color) {
    if (!state.teamMode) return null;
    const idx = state.activeColors.indexOf(color);
    if (idx === -1) return null;
    return idx % 2 === 0 ? "A" : "B";
  }

  function getTokensToWin(variant) { return variant === "quick" ? 2 : 4; }

  function getPlayerFinishedCount(state, color) {
    let count = 0;
    for (const p of state.tokens[color]) if (p === HOME_GOAL) count++;
    return count;
  }

  function isPlayerFinished(state, color) {
    return getPlayerFinishedCount(state, color) >= getTokensToWin(state.variant);
  }

  function getControlledColor(state, turnColor) {
    if (!isPlayerFinished(state, turnColor)) return turnColor;
    if (state.teamMode) {
      const myTeam = getTeamOf(state, turnColor);
      const startIdx = state.activeColors.indexOf(turnColor);
      const n = state.activeColors.length;
      for (let step = 1; step < n; step++) {
        const mate = state.activeColors[(startIdx + step) % n];
        if (getTeamOf(state, mate) === myTeam && !isPlayerFinished(state, mate)) return mate;
      }
    }
    return null;
  }

  function createInitialGameState(opts) {
    const o = opts || {};
    const activeColors = (o.activeColors || ["red", "yellow"]).slice();
    const variant = o.variant || "classic";
    let maxArm = 4;
    for (const c of activeColors) {
      const idx = COLORS.indexOf(c) + 1;
      if (idx > maxArm) maxArm = idx;
    }
    const boardArms = Math.max(4, Math.min(8, maxArm));

    const tokens = {}, kills = {}, rerollsLeft = {}, stats = {};
    for (const c of COLORS) {
      tokens[c] = [-1, -1, -1, -1];
      kills[c] = 0;
      rerollsLeft[c] = o.luckyReroll ? 1 : 0;
      stats[c] = { rolls: 0, sixes: 0, captures: 0, lost: 0 };
    }

    if (variant === "quick") {
      for (const c of activeColors) tokens[c][0] = 0;
    } else if (variant === "chaos") {
      for (const c of activeColors) { tokens[c][0] = 0; tokens[c][1] = 0; }
    }

    return {
      boardArms: boardArms,
      activeColors: activeColors,
      variant: variant,
      teamMode: !!o.teamMode,
      safeStars: o.safeStars !== false,
      safePairs: !!o.safePairs,
      captureBonus: o.captureBonus !== false,
      deployOnOne: variant === "chaos" ? true : !!o.deployOnOne,
      strictSixes: o.strictSixes !== false,
      fullPodium: !!o.fullPodium,
      luckyReroll: !!o.luckyReroll,
      tokens: tokens,
      kills: kills,
      rerollsLeft: rerollsLeft,
      stats: stats,
      turnIndex: 0,
      phase: "roll",
      dice: null,
      canRerollThisTurn: false,
      consecutiveSixes: 0,
      finishOrder: [],
      winner: null,
      logs: [],
    };
  }

  function computeTargetProgress(state, color, currentProg, dice) {
    if (currentProg === HOME_GOAL) return null;
    if (currentProg === -1) {
      const canDeploy = dice === 6 || (state.deployOnOne && dice === 1);
      return canDeploy ? 0 : null;
    }
    if (currentProg >= HOME_COL_BASE) {
      const next = currentProg + dice;
      return next <= HOME_GOAL ? next : null;
    }

    const trackLen = getTrackLen(state.boardArms);
    const entry = getHomeEntryStep(state.boardArms);

    if (state.variant === "master" && state.kills[color] === 0) return (currentProg + dice) % trackLen;
    if (currentProg > entry) return (currentProg + dice) % trackLen;

    const rawNext = currentProg + dice;
    if (rawNext <= entry) return rawNext;

    const hcOffset = rawNext - entry - 1;
    if (hcOffset <= 5) return HOME_COL_BASE + hcOffset;
    return null;
  }

  function getLegalMoves(state) {
    if (state.phase !== "move" || state.dice === null) return [];
    const turnColor = state.activeColors[state.turnIndex];
    const moveColor = getControlledColor(state, turnColor);
    if (!moveColor) return [];

    const moves = [], arr = state.tokens[moveColor];
    for (let idx = 0; idx < 4; idx++) {
      const nextProg = computeTargetProgress(state, moveColor, arr[idx], state.dice);
      if (nextProg !== null) moves.push({ color: moveColor, tokenIndex: idx, fromProg: arr[idx], toProg: nextProg });
    }
    return moves;
  }

  function advanceTurn(state) {
    const n = state.activeColors.length;
    for (let step = 1; step <= n; step++) {
      const idx = (state.turnIndex + step) % n;
      const c = state.activeColors[idx];
      if (getControlledColor(state, c) !== null) {
        state.turnIndex = idx;
        state.consecutiveSixes = 0;
        state.phase = "roll";
        state.dice = null;
        state.canRerollThisTurn = false;
        return;
      }
    }
    state.phase = "finished";
  }

  function pushLog(state, text) {
    state.logs.push(text);
    if (state.logs.length > 50) state.logs.shift();
  }

  function checkVictory(state) {
    const need = getTokensToWin(state.variant);
    if (state.teamMode) {
      let aDone = 0, aTarget = 0, bDone = 0, bTarget = 0;
      for (const c of state.activeColors) {
        const cnt = getPlayerFinishedCount(state, c);
        if (getTeamOf(state, c) === "A") { aDone += cnt; aTarget += need; }
        else { bDone += cnt; bTarget += need; }
      }
      if (aTarget > 0 && aDone >= aTarget) { state.winner = "Team A"; state.phase = "finished"; pushLog(state, "🏆 Team A wins the match!"); return true; }
      if (bTarget > 0 && bDone >= bTarget) { state.winner = "Team B"; state.phase = "finished"; pushLog(state, "🏆 Team B wins the match!"); return true; }
      return false;
    }

    for (const c of state.activeColors) {
      if (isPlayerFinished(state, c) && !state.finishOrder.includes(c)) {
        state.finishOrder.push(c);
        const place = state.finishOrder.length;
        const medal = place === 1 ? "🥇" : place === 2 ? "🥈" : place === 3 ? "🥉" : "#" + place;
        pushLog(state, medal + " " + COLOR_NAMES[c] + " finished in place #" + place + "!");
      }
    }

    const doneGoal = state.fullPodium ? Math.max(1, state.activeColors.length - 1) : 1;
    if (state.finishOrder.length >= doneGoal) {
      for (const c of state.activeColors) if (!state.finishOrder.includes(c)) state.finishOrder.push(c);
      state.winner = state.finishOrder[0];
      state.phase = "finished";
      pushLog(state, !state.fullPodium ? "🏆 " + COLOR_NAMES[state.winner] + " wins the match!" : "🏆 Podium complete! " + COLOR_NAMES[state.winner] + " takes 1st place!");
      return true;
    }
    return false;
  }

  function applyDiceRoll(state, rollValue, isReroll) {
    if (isReroll) {
      if (state.phase !== "move" || !state.canRerollThisTurn) return null;
      const tc = state.activeColors[state.turnIndex];
      if ((state.rerollsLeft[tc] || 0) <= 0) return null;
      state.rerollsLeft[tc] -= 1;
      if (state.dice === 6 && state.consecutiveSixes > 0) state.consecutiveSixes -= 1;
      state.phase = "roll";
    }
    if (state.phase !== "roll") return null;

    const turnColor = state.activeColors[state.turnIndex];
    state.dice = rollValue;
    state.stats[turnColor].rolls += 1;
    if (rollValue === 6) state.stats[turnColor].sixes += 1;

    if (rollValue === 6) {
      state.consecutiveSixes += 1;
      if (state.strictSixes && state.consecutiveSixes >= 3) {
        pushLog(state, COLOR_NAMES[turnColor] + " rolled three 6s — turn forfeited!");
        advanceTurn(state);
        return { forfeited: true, autoSkipped: false, legalMoves: [] };
      }
    } else {
      state.consecutiveSixes = 0;
    }

    state.phase = "move";
    state.canRerollThisTurn = !isReroll && (state.rerollsLeft[turnColor] || 0) > 0;
    const legalMoves = getLegalMoves(state);
    if (legalMoves.length === 0) {
      if (state.canRerollThisTurn) {
        pushLog(state, COLOR_NAMES[turnColor] + " rolled " + rollValue + " (no moves — Re-Roll or Pass)");
        return { forfeited: false, autoSkipped: false, legalMoves: [], rerollAvailable: true };
      }
      pushLog(state, COLOR_NAMES[turnColor] + " rolled " + rollValue + " (no moves)");
      advanceTurn(state);
      return { forfeited: false, autoSkipped: true, legalMoves: [] };
    }

    return { forfeited: false, autoSkipped: false, legalMoves: legalMoves };
  }

  function passNoMovesTurn(state) {
    if (state.phase !== "move" || getLegalMoves(state).length > 0) return false;
    const turnColor = state.activeColors[state.turnIndex];
    pushLog(state, COLOR_NAMES[turnColor] + " passed turn");
    advanceTurn(state);
    return true;
  }

  function applyTokenMove(state, tokenIndex) {
    if (state.phase !== "move") return null;
    const legal = getLegalMoves(state);
    const move = legal.find(function (m) { return m.tokenIndex === tokenIndex; });
    if (!move) return null;

    const turnColor = state.activeColors[state.turnIndex];
    const moveColor = move.color;
    const trackLen = getTrackLen(state.boardArms);

    state.tokens[moveColor][tokenIndex] = move.toProg;
    state.canRerollThisTurn = false;

    const capturedList = [];
    let blockedByShield = false;
    if (move.toProg >= 0 && move.toProg < trackLen) {
      const tile = getGlobalTile(state, moveColor, move.toProg);
      if (!isTileSafe(state, tile)) {
        for (const opp of state.activeColors) {
          if (opp === moveColor) continue;
          if (state.teamMode && getTeamOf(state, opp) === getTeamOf(state, moveColor)) continue;

          const oppIndices = [];
          for (let j = 0; j < 4; j++) {
            const opProg = state.tokens[opp][j];
            if (opProg >= 0 && opProg < trackLen && getGlobalTile(state, opp, opProg) === tile) oppIndices.push(j);
          }
          if (oppIndices.length >= 2 && state.safePairs) {
            blockedByShield = true;
          } else if (oppIndices.length > 0) {
            for (const j of oppIndices) {
              state.tokens[opp][j] = -1;
              capturedList.push(opp);
              state.stats[opp].lost += 1;
            }
          }
        }
      }
    }

    if (capturedList.length > 0) {
      state.kills[moveColor] += capturedList.length;
      state.stats[turnColor].captures += capturedList.length;
    }

    const reachedHome = move.toProg === HOME_GOAL;
    const deployed = move.fromProg === -1;

    let logMsg = COLOR_NAMES[turnColor] + " rolled " + state.dice;
    if (moveColor !== turnColor) logMsg += " (for " + COLOR_NAMES[moveColor] + ")";
    if (deployed) logMsg += " → deployed token!";
    else if (reachedHome) logMsg += " → token reached HOME!";
    else if (capturedList.length > 0) logMsg += " → captured " + COLOR_NAMES[capturedList[0]] + "!";
    else if (blockedByShield) logMsg += " → shared shielded pair";
    else logMsg += " → moved";
    pushLog(state, logMsg);

    const won = checkVictory(state);
    if (won) return { move: move, capturedList: capturedList, reachedHome: reachedHome, won: true, bonusRoll: false };

    const turnFinishedNow = getControlledColor(state, turnColor) === null;
    const bonusRoll = !turnFinishedNow && (state.dice === 6 || reachedHome || (state.captureBonus && capturedList.length > 0));

    if (bonusRoll) { state.phase = "roll"; state.dice = null; }
    else advanceTurn(state);

    return { move: move, capturedList: capturedList, reachedHome: reachedHome, won: false, bonusRoll: bonusRoll };
  }

  function getNormalizedProgress(state, prog) {
    if (prog === -1) return 0;
    const entry = getHomeEntryStep(state.boardArms);
    if (prog >= HOME_COL_BASE) return (entry + 1) + (prog - HOME_COL_BASE) + 1;
    return prog + 1;
  }

  function getStandings(state) {
    const rows = state.activeColors.map(function (c) {
      const finished = getPlayerFinishedCount(state, c);
      let progSum = 0;
      for (const p of state.tokens[c]) progSum += getNormalizedProgress(state, p);
      const finishIdx = state.finishOrder.indexOf(c);
      const finishBonus = finishIdx !== -1 ? (state.activeColors.length - finishIdx) * 100000 : 0;
      return {
        color: c, name: COLOR_NAMES[c], finished: finished, kills: state.kills[c],
        rolls: state.stats[c].rolls, sixes: state.stats[c].sixes,
        score: finishBonus + finished * 1000 + progSum,
      };
    });
    rows.sort(function (a, b) { return b.score - a.score; });
    return rows;
  }

  function chooseAIMove(state, difficulty) {
    const legal = getLegalMoves(state);
    if (legal.length === 0) return null;
    if (legal.length === 1) return legal[0].tokenIndex;
    const diff = difficulty || "smart";
    if (diff === "casual" && Math.random() < 0.45) return legal[Math.floor(Math.random() * legal.length)].tokenIndex;

    const entry = getHomeEntryStep(state.boardArms);
    const trackLen = getTrackLen(state.boardArms);
    const maxNorm = entry + 7;
    let bestMove = legal[0], bestScore = -Infinity;

    for (const m of legal) {
      let score = 0;
      const c = m.color;
      const fromTile = getGlobalTile(state, c, m.fromProg);
      const toTile = getGlobalTile(state, c, m.toProg);

      if (m.toProg === HOME_GOAL) score += 145;
      if (m.fromProg === -1) score += 95;
      if (m.fromProg < HOME_COL_BASE && m.toProg >= HOME_COL_BASE) score += 92;

      if (toTile !== -1) {
        if (!isTileSafe(state, toTile)) {
          for (const opp of state.activeColors) {
            if (opp === c) continue;
            if (state.teamMode && getTeamOf(state, opp) === getTeamOf(state, c)) continue;
            let oppCount = 0, oppMaxProg = 0;
            for (const opProg of state.tokens[opp]) {
              if (opProg >= 0 && opProg < trackLen && getGlobalTile(state, opp, opProg) === toTile) {
                oppCount++; if (opProg > oppMaxProg) oppMaxProg = opProg;
              }
            }
            if (oppCount === 1 || (!state.safePairs && oppCount > 0)) score += 155 + oppMaxProg * 1.5;
          }
        }
        if (state.safePairs) {
          for (const myProg of state.tokens[c]) {
            if (myProg >= 0 && myProg < trackLen && getGlobalTile(state, c, myProg) === toTile) score += 36;
          }
        }
      }

      if (toTile !== -1 && isTileSafe(state, toTile)) score += 48;

      if (diff !== "casual") {
        const countThreats = function (tile) {
          if (tile === -1 || isTileSafe(state, tile)) return 0;
          let threats = 0;
          for (const opp of state.activeColors) {
            if (opp === c) continue;
            if (state.teamMode && getTeamOf(state, opp) === getTeamOf(state, c)) continue;
            for (const opProg of state.tokens[opp]) {
              if (opProg >= 0 && opProg < trackLen) {
                const dist = (tile - getGlobalTile(state, opp, opProg) + trackLen) % trackLen;
                if (dist >= 1 && dist <= 6) threats++;
              }
            }
          }
          return threats;
        };
        score += (countThreats(fromTile) - countThreats(toTile)) * 42;
      }

      score += (getNormalizedProgress(state, m.toProg) / maxNorm) * 50;
      if (diff === "smart") score += (Math.random() - 0.5) * 14;
      if (score > bestScore) { bestScore = score; bestMove = m; }
    }
    return bestMove.tokenIndex;
  }

  return {
    COLORS: COLORS, COLOR_NAMES: COLOR_NAMES, COLOR_HEX: COLOR_HEX,
    HOME_COL_BASE: HOME_COL_BASE, HOME_GOAL: HOME_GOAL,
    TRACK_COORDS_4: TRACK_COORDS_4, HOME_STRETCH_COORDS_4: HOME_STRETCH_COORDS_4,
    getArmIndex: getArmIndex, getStartTile: getStartTile, getTrackLen: getTrackLen,
    getHomeEntryStep: getHomeEntryStep, getGlobalTile: getGlobalTile,
    isStartTile: isStartTile, isStarTile: isStarTile, isTileSafe: isTileSafe,
    getTeamOf: getTeamOf, getTokensToWin: getTokensToWin,
    getPlayerFinishedCount: getPlayerFinishedCount, isPlayerFinished: isPlayerFinished,
    getControlledColor: getControlledColor, createInitialGameState: createInitialGameState,
    getLegalMoves: getLegalMoves, applyDiceRoll: applyDiceRoll, passNoMovesTurn: passNoMovesTurn,
    applyTokenMove: applyTokenMove, getStandings: getStandings, chooseAIMove: chooseAIMove,
  };
}

const Ludo = createLudoEngine();

// ============================================================================
// 2. EMBEDDED HTML / CSS / BROWSER UI (Zero Template-Literal Backslash Traps)
// ============================================================================
const HTML_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bun Ludo — 2 to 8 Players</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #162033;
      --panel-2: #1f2d45;
      --border: #2c3e5a;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #10b981;
      --accent-hover: #059669;
      --danger: #ef4444;
      --red: #ef4444;
      --green: #22c55e;
      --yellow: #eab308;
      --blue: #3b82f6;
      --purple: #a855f7;
      --orange: #f97316;
      --cyan: #06b6d4;
      --pink: #ec4899;
      --board-bg: #f8fafc;
      --cell-bg: #ffffff;
      --cell-border: #cbd5e1;
      --star-bg: #eef2f6;
    }

    body.board-wood { --board-bg: #e7c99b; --cell-bg: #fdf3e1; --cell-border: #c29a61; --star-bg: #f3e0be; }
    body.board-midnight { --board-bg: #090e1a; --cell-bg: #1e293b; --cell-border: #334155; --star-bg: #273449; }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    #loading-screen {
      position: fixed; inset: 0; z-index: 9999;
      background: radial-gradient(circle at center, #1e293b 0%, #090e1a 78%);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 24px;
      transition: opacity 0.3s ease;
    }
    #loading-screen.fade-out { opacity: 0; pointer-events: none; }
    .loading-logo { font-size: 3.3rem; animation: bounceLogo 1s ease-in-out infinite alternate; }
    @keyframes bounceLogo { from { transform: translateY(0) scale(1); } to { transform: translateY(-6px) scale(1.07); } }
    .loading-title { font-size: 2rem; font-weight: 800; letter-spacing: 0.5px; }
    .loading-credit { font-size: 1.05rem; font-weight: 600; color: #34d399; letter-spacing: 0.4px; }
    .loading-bar-track { width: min(280px, 78vw); height: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 999px; overflow: hidden; margin-top: 4px; }
    .loading-bar-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #10b981, #38bdf8); animation: loadProgress3s 3s linear forwards; }
    @keyframes loadProgress3s { from { width: 0%; } to { width: 100%; } }
    .loading-github {
      position: fixed; right: 20px; bottom: 18px; display: inline-flex; align-items: center; gap: 8px;
      padding: 8px 14px; border-radius: 10px; background: rgba(30, 41, 59, 0.92); border: 1px solid #334155;
      color: #f1f5f9; text-decoration: none; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.88rem; font-weight: 600; cursor: pointer; z-index: 10000;
    }
    .loading-github:hover { background: #334155; border-color: #38bdf8; color: #38bdf8; }

    header {
      background: var(--panel); border-bottom: 1px solid var(--border); padding: 10px 18px;
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 1.15rem; flex-wrap: wrap; }
    .badge { font-size: 0.72rem; font-weight: 600; padding: 3px 9px; border-radius: 999px; background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
    .badge.offline { background: rgba(239, 68, 68, 0.15); color: #f87171; border-color: rgba(239, 68, 68, 0.35); }
    .badge.internet { background: rgba(56, 189, 248, 0.15); color: #38bdf8; border-color: rgba(56, 189, 248, 0.35); }
    .badge.ping-warn { background: rgba(245, 158, 11, 0.15); color: #fcd34d; border-color: rgba(245, 158, 11, 0.35); }
    .header-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

    button {
      font: inherit; cursor: pointer; border: 1px solid var(--border); background: var(--panel-2); color: var(--text);
      padding: 8px 14px; border-radius: 8px; font-weight: 600; touch-action: manipulation; transition: background 0.15s;
    }
    button:hover:not(:disabled) { background: #2d4061; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button.primary { background: var(--accent); border-color: var(--accent); color: #052e16; }
    button.primary:hover:not(:disabled) { background: var(--accent-hover); }
    button.online-btn { background: rgba(56, 189, 248, 0.16); border-color: rgba(56, 189, 248, 0.45); color: #7dd3fc; }
    button.warn-btn { background: rgba(245, 158, 11, 0.18); border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; }
    button.danger { background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.4); color: #fca5a5; }
    button.small { padding: 5px 10px; font-size: 0.84rem; }

    input, select { font: inherit; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; min-width: 0; }
    main { flex: 1; width: 100%; max-width: 1120px; margin: 0 auto; padding: 16px; }
    @media (max-width: 600px) { main { padding: 10px; } header { padding: 10px 12px; } }
    .hidden { display: none !important; }

    .lobby-shell { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
    .lobby-top, .tunnel-bar {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
    }
    .tunnel-bar { border-color: rgba(56, 189, 248, 0.35); }
    .name-group { display: flex; align-items: center; gap: 10px; }
    .lan-info { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--muted); }
    .lan-url-pill { display: inline-flex; align-items: center; gap: 6px; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; color: #38bdf8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; }

    .mode-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    @media (max-width: 640px) { .mode-tabs { grid-template-columns: repeat(2, 1fr); } }
    .mode-tab { padding: 11px 10px; text-align: center; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; font-size: 0.92rem; }
    .mode-tab.active { background: var(--accent); border-color: var(--accent); color: #052e16; }

    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 20px; display: flex; flex-direction: column; gap: 14px; }
    .card h2 { font-size: 1.15rem; }
    .card p.sub { color: var(--muted); font-size: 0.88rem; line-height: 1.4; }
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
    .form-row { display: flex; flex-direction: column; gap: 5px; }
    .form-row label { font-size: 0.82rem; color: var(--muted); font-weight: 600; }
    .checks-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 8px; background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
    .check-row { display: flex; align-items: center; gap: 8px; font-size: 0.87rem; cursor: pointer; }
    .check-row input { width: 16px; height: 16px; accent-color: var(--accent); }

    .host-split { display: grid; grid-template-columns: 1fr 220px; gap: 18px; align-items: start; }
    @media (max-width: 680px) { .host-split { grid-template-columns: 1fr; } }
    .inline-form { display: flex; gap: 8px; }
    .inline-form input { flex: 1; text-transform: uppercase; letter-spacing: 2px; font-weight: 700; }
    .rooms-list { display: flex; flex-direction: column; gap: 8px; max-height: 240px; overflow-y: auto; }
    .room-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; }
    .room-meta { font-size: 0.82rem; color: var(--muted); }
    .room-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; color: var(--accent); }

    .pp-seats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px; }
    .seat-config-row { display: grid; grid-template-columns: 58px 86px 1fr; gap: 6px; align-items: center; font-size: 0.84rem; background: var(--bg); padding: 6px 8px; border-radius: 8px; border: 1px solid var(--border); }

    .host-pin-box { width: 100%; background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.45); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; }
    .host-pin-label { font-size: 0.78rem; font-weight: 700; color: #fcd34d; text-transform: uppercase; }
    .host-pin-digits { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.75rem; font-weight: 800; letter-spacing: 6px; color: #ffffff; }
    .pin-entry-input { width: 190px; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.9rem; font-weight: 800; letter-spacing: 8px; padding: 10px 12px; }
    .pin-error-text { color: #fca5a5; font-size: 0.86rem; min-height: 18px; }

    .qr-box { background: #ffffff; padding: 8px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35); align-self: center; }
    .qr-canvas { display: block; width: 170px; height: 170px; image-rendering: pixelated; image-rendering: crisp-edges; }
    .qr-canvas.mini { width: 132px; height: 132px; }
    .qr-url-text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.76rem; color: #38bdf8; word-break: break-all; text-align: center; }
    .lobby-qr-preview { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }

    .game-layout { display: grid; grid-template-columns: minmax(280px, 580px) minmax(280px, 1fr); gap: 18px; align-items: start; }
    @media (max-width: 900px) { .game-layout { grid-template-columns: 1fr; } }

    .board-column { display: flex; flex-direction: column; gap: 8px; align-items: center; }
    .players-grid { width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 6px; }
    .p-card { background: var(--panel); border: 2px solid var(--border); border-radius: 9px; padding: 6px 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 0.8rem; }
    .p-card.active { box-shadow: 0 0 12px rgba(255, 255, 255, 0.16); background: var(--panel-2); }
    .p-card.red.active { border-color: var(--red); }
    .p-card.green.active { border-color: var(--green); }
    .p-card.yellow.active { border-color: var(--yellow); }
    .p-card.blue.active { border-color: var(--blue); }
    .p-card.purple.active { border-color: var(--purple); }
    .p-card.orange.active { border-color: var(--orange); }
    .p-card.cyan.active { border-color: var(--cyan); }
    .p-card.pink.active { border-color: var(--pink); }

    .p-swatch { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
    .p-swatch.red { background: var(--red); }
    .p-swatch.green { background: var(--green); }
    .p-swatch.yellow { background: var(--yellow); }
    .p-swatch.blue { background: var(--blue); }
    .p-swatch.purple { background: var(--purple); }
    .p-swatch.orange { background: var(--orange); }
    .p-swatch.cyan { background: var(--cyan); }
    .p-swatch.pink { background: var(--pink); }

    .ludo-board-wrap {
      width: min(100%, 540px, 64vh); aspect-ratio: 1 / 1; background: var(--board-bg);
      border: 4px solid #334155; border-radius: 12px; overflow: hidden;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45); user-select: none; touch-action: manipulation; position: relative;
    }
    @media (max-width: 600px) { .ludo-board-wrap { width: 100%; } }

    .ludo-grid { display: grid; grid-template-columns: repeat(15, 1fr); grid-template-rows: repeat(15, 1fr); width: 100%; height: 100%; }
    .l-cell { position: relative; border: 0.5px solid var(--cell-border); background: var(--cell-bg); display: flex; align-items: center; justify-content: center; overflow: visible; }
    .l-cell.start-red, .l-cell.home-red { background: #ef4444; color: #ffffff; }
    .l-cell.start-green, .l-cell.home-green { background: #22c55e; color: #ffffff; }
    .l-cell.start-yellow, .l-cell.home-yellow { background: #eab308; color: #1e293b; }
    .l-cell.start-blue, .l-cell.home-blue { background: #3b82f6; color: #ffffff; }
    .l-cell.star-cell { background: var(--star-bg); color: #94a3b8; }
    .l-cell.has-movable { cursor: pointer; }
    .cell-icon { font-size: clamp(0.6rem, 1.7vw, 1rem); font-weight: 800; pointer-events: none; opacity: 0.88; line-height: 1; }

    .yard { position: relative; padding: 12%; display: flex; align-items: center; justify-content: center; border: 1px solid rgba(15, 23, 42, 0.25); }
    .yard.red { grid-column: 1 / 7; grid-row: 1 / 7; background: #ef4444; }
    .yard.green { grid-column: 10 / 16; grid-row: 1 / 7; background: #22c55e; }
    .yard.yellow { grid-column: 10 / 16; grid-row: 10 / 16; background: #eab308; }
    .yard.blue { grid-column: 1 / 7; grid-row: 10 / 16; background: #3b82f6; }
    .yard-inner { width: 100%; height: 100%; background: var(--cell-bg); border-radius: 14px; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 14%; padding: 14%; box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.15); }
    .yard-slot { border-radius: 50%; background: var(--star-bg); border: 2px solid var(--cell-border); display: flex; align-items: center; justify-content: center; position: relative; }

    .center-home { grid-column: 7 / 10; grid-row: 7 / 10; position: relative; border: 1px solid #475569; background: #ffffff; }
    .center-home svg { width: 100%; height: 100%; display: block; }
    .home-count { position: absolute; font-size: clamp(0.65rem, 1.5vw, 0.9rem); font-weight: 800; color: #ffffff; text-shadow: 0 1px 3px rgba(0, 0, 0, 0.7); pointer-events: none; }
    .home-count.red { left: 10%; top: 50%; transform: translateY(-50%); }
    .home-count.green { top: 8%; left: 50%; transform: translateX(-50%); }
    .home-count.yellow { right: 10%; top: 50%; transform: translateY(-50%); color: #1e293b; text-shadow: none; }
    .home-count.blue { bottom: 8%; left: 50%; transform: translateX(-50%); }

    .tokens-layer { position: absolute; inset: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 1px; pointer-events: none; z-index: 4; }
    .token { width: 78%; height: 78%; border-radius: 50%; border: 2.5px solid #ffffff; box-shadow: 0 2px 5px rgba(0, 0, 0, 0.45), inset 0 -2px 3px rgba(0, 0, 0, 0.25); pointer-events: auto; display: flex; align-items: center; justify-content: center; position: relative; }
    .tokens-layer.multi .token { width: 46%; height: 46%; border-width: 1.8px; }
    .token.red { background: radial-gradient(circle at 35% 30%, #f87171, #dc2626); }
    .token.green { background: radial-gradient(circle at 35% 30%, #4ade80, #16a34a); }
    .token.yellow { background: radial-gradient(circle at 35% 30%, #fde047, #ca8a04); }
    .token.blue { background: radial-gradient(circle at 35% 30%, #60a5fa, #2563eb); }
    .token.movable { cursor: pointer; z-index: 15; animation: pulseToken 0.8s infinite alternate; box-shadow: 0 0 0 3px #0f172a, 0 0 10px 3px #ffffff; }
    @keyframes pulseToken { from { transform: scale(1); } to { transform: scale(1.18); } }

    .radial-svg { width: 100%; height: 100%; display: block; }
    .svg-token-movable { cursor: pointer; animation: pulseSvgToken 0.8s infinite alternate; transform-box: fill-box; transform-origin: center; }
    @keyframes pulseSvgToken { from { transform: scale(1); } to { transform: scale(1.2); } }

    .dice-bar { width: 100%; max-width: 540px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .dice-wrap { display: flex; align-items: center; gap: 12px; }
    .dice-cube { width: 52px; height: 52px; background: #ffffff; color: #0f172a; border-radius: 10px; border: 3px solid #cbd5e1; display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr); padding: 7px; gap: 3px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35); cursor: pointer; }
    .dice-cube.rolling { animation: tumbleDice 0.35s linear infinite; }
    @keyframes tumbleDice { 0% { transform: rotate(0deg) scale(1.05); } 50% { transform: rotate(180deg) scale(0.95); } 100% { transform: rotate(360deg) scale(1.05); } }
    .pip { width: 100%; height: 100%; border-radius: 50%; background: transparent; }
    .pip.on { background: #0f172a; }
    .dice-cube.six .pip.on { background: #dc2626; }

    .sidebar { display: flex; flex-direction: column; gap: 10px; }
    .status-box, .logs-box, .chat-box { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 9px; }
    .share-banner { background: var(--bg); border: 1px dashed var(--accent); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; align-items: center; gap: 9px; font-size: 0.86rem; text-align: center; }
    .reclaim-banner { background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 8px; padding: 8px 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 0.85rem; }
    .controls-row { display: flex; flex-wrap: wrap; gap: 7px; }
    .logs-scroll { height: 135px; overflow-y: auto; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 8px; font-size: 0.82rem; display: flex; flex-direction: column; gap: 4px; }
    .chat-log { height: 100px; overflow-y: auto; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 8px; font-size: 0.83rem; display: flex; flex-direction: column; gap: 4px; }
    .emoji-bar { display: flex; gap: 4px; flex-wrap: wrap; }
    .emoji-btn { padding: 3px 8px; font-size: 1rem; }
    .chat-form { display: flex; gap: 6px; }
    .chat-form input { flex: 1; }

    .modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.82); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 50; }
    .modal-card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 20px; width: 100%; max-width: 470px; display: flex; flex-direction: column; gap: 14px; }
    .modal-card h3 { font-size: 1.15rem; }
    .modal-card p, .modal-card li { color: var(--muted); font-size: 0.9rem; line-height: 1.5; }
    .modal-card ul { padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
    .toast { position: fixed; bottom: 20px; right: 20px; background: var(--panel-2); border: 1px solid var(--border); padding: 10px 16px; border-radius: 8px; box-shadow: 0 10px 25px rgba(0, 0, 0, 0.4); z-index: 60; font-size: 0.9rem; }
  </style>
</head>
<body>
  <div id="loading-screen">
    <div class="loading-logo">🎲</div>
    <div class="loading-title">Bun Ludo</div>
    <div class="loading-credit">made by aliplayz24-arch</div>
    <div class="loading-bar-track"><div class="loading-bar-fill"></div></div>
    <a id="loading-github-link" class="loading-github" href="https://github.com/aliplayz24-arch/" target="_blank" rel="noopener noreferrer">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55 0-.27-.01-1.16-.02-2.1-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.8 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.66.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>
      <span>github.com/aliplayz24-arch/</span>
    </a>
  </div>
  <script>
    (function () {
      var screen = document.getElementById("loading-screen");
      var ghLink = document.getElementById("loading-github-link");
      window.__loadingDone = false;
      if (ghLink) {
        ghLink.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          window.open("https://github.com/aliplayz24-arch/", "_blank", "noopener,noreferrer");
        });
      }
      setTimeout(function () {
        window.__loadingDone = true;
        if (screen) {
          screen.classList.add("fade-out");
          setTimeout(function () {
            screen.style.display = "none";
            var pinModal = document.getElementById("pin-modal");
            var pinInput = document.getElementById("pin-input");
            if (pinModal && !pinModal.classList.contains("hidden") && pinInput) pinInput.focus();
          }, 300);
        }
      }, 3000);
    })();
  </script>

  <header>
    <div class="brand">
      <span>🎲 Bun Ludo <small style="font-weight:500;color:var(--muted);font-size:0.8rem;">2–8P</small></span>
      <span id="conn-badge" class="badge offline">Connecting...</span>
      <span id="ping-badge" class="badge hidden"></span>
      <span id="internet-badge" class="badge internet hidden">🌍 Online Ready</span>
    </div>
    <div class="header-actions">
      <button id="lobby-qr-btn" class="small">📱 Share QR</button>
      <button id="help-btn" class="small">? Rules &amp; Guide</button>
      <button id="settings-btn" class="small">⚙ Settings</button>
    </div>
  </header>

  <main>
    <section id="lobby-view" class="lobby-shell">
      <div class="lobby-top">
        <div class="name-group">
          <label for="player-name" style="font-weight:600;color:var(--muted);">Your Name</label>
          <input id="player-name" type="text" maxlength="20" placeholder="Player" />
        </div>
        <div class="lan-info">
          <span>Share Links:</span>
          <div id="lan-urls-container" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <span class="lan-url-pill">Detecting LAN...</span>
          </div>
        </div>
      </div>

      <div class="tunnel-bar">
        <div style="display:flex;flex-direction:column;gap:3px;flex:1;min-width:220px;">
          <div style="font-weight:700;font-size:0.93rem;">🌍 Bun-Native Multi-Layer Online Pipeline</div>
          <div id="tunnel-status-text" style="font-size:0.82rem;color:var(--muted);">
            Uses Bun UDP UPnP/STUN + Cloudflare + bunx + SSH fallbacks.
          </div>
          <div id="tunnel-note-text" class="hidden" style="font-size:0.78rem;color:#fcd34d;"></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button id="toggle-tunnel-btn" class="small online-btn">🌍 Enable Online Link</button>
          <button id="cancel-tunnel-btn" class="small danger hidden">✕ Cancel</button>
          <button id="custom-url-btn" class="small">✎ Custom URL</button>
        </div>
      </div>

      <div class="mode-tabs">
        <button type="button" class="mode-tab active" data-tab="tab-ai">🤖 vs Computer</button>
        <button type="button" class="mode-tab" data-tab="tab-host">🌐 Host Party</button>
        <button type="button" class="mode-tab" data-tab="tab-join">🔗 Join Party</button>
        <button type="button" class="mode-tab" data-tab="tab-local">👥 Pass &amp; Play</button>
      </div>

      <div id="tab-ai" class="card tab-panel">
        <h2>🤖 Play vs Computer (2–8 Players)</h2>
        <p class="sub">Play offline against AI bots on the Classic 15×15 board (2–4P) or Radial Star board (5–8P).</p>
        <div class="form-grid">
          <div class="form-row">
            <label for="ai-players">Players / Teams</label>
            <select id="ai-players">
              <option value="2">2 Players (1v1)</option>
              <option value="3">3 Players</option>
              <option value="4" selected>4 Players</option>
              <option value="5">5 Players (Star)</option>
              <option value="6">6 Players (Star)</option>
              <option value="7">7 Players (Star)</option>
              <option value="8">8 Players (Star)</option>
              <option value="teams4">2v2 Teams (4P)</option>
              <option value="teams6">3v3 Teams (6P)</option>
              <option value="teams8">4v4 Teams (8P)</option>
            </select>
          </div>
          <div class="form-row">
            <label for="ai-color">Your Color</label>
            <select id="ai-color">
              <option value="red">Red</option>
              <option value="green">Green</option>
              <option value="yellow">Yellow</option>
              <option value="blue">Blue</option>
              <option value="purple">Purple (5–8P)</option>
              <option value="orange">Orange (6–8P)</option>
              <option value="cyan">Cyan (7–8P)</option>
              <option value="pink">Pink (8P)</option>
            </select>
          </div>
          <div class="form-row">
            <label for="ai-diff">AI Difficulty</label>
            <select id="ai-diff">
              <option value="casual">Casual</option>
              <option value="smart" selected>Smart</option>
              <option value="master">Master</option>
            </select>
          </div>
          <div class="form-row">
            <label for="ai-variant">Rule Preset</label>
            <select id="ai-variant">
              <option value="classic" selected>Classic (4 Home)</option>
              <option value="quick">Quick (2 Home)</option>
              <option value="master">Master (Kill-to-Home)</option>
              <option value="chaos">Chaos (2 Out, 1/6)</option>
            </select>
          </div>
        </div>
        <div class="checks-grid">
          <label class="check-row"><input id="ai-stars" type="checkbox" checked /><span>Safe Stars</span></label>
          <label class="check-row"><input id="ai-pairs" type="checkbox" /><span>Safe Pairs (Shield)</span></label>
          <label class="check-row"><input id="ai-capbonus" type="checkbox" checked /><span>Capture Bonus Roll</span></label>
          <label class="check-row"><input id="ai-reroll" type="checkbox" /><span>1× Lucky Re-Roll</span></label>
          <label class="check-row"><input id="ai-one" type="checkbox" /><span>Deploy on 1 or 6</span></label>
          <label class="check-row"><input id="ai-podium" type="checkbox" /><span>Full Podium</span></label>
        </div>
        <button id="start-ai-btn" class="primary">Start vs Computer</button>
      </div>

      <div id="tab-host" class="card tab-panel hidden">
        <h2>🌐 Host Online / LAN Party</h2>
        <p class="sub">Host 2–8P or Teams. Friends open your Join Link or scan the QR code and enter the 4-digit Host PIN shown only on your screen.</p>
        <div class="host-split">
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="form-grid">
              <div class="form-row">
                <label for="lan-players">Players / Teams</label>
                <select id="lan-players">
                  <option value="2">2 Players (1v1)</option>
                  <option value="3">3 Players</option>
                  <option value="4" selected>4 Players</option>
                  <option value="5">5 Players (Star)</option>
                  <option value="6">6 Players (Star)</option>
                  <option value="7">7 Players (Star)</option>
                  <option value="8">8 Players (Star)</option>
                  <option value="teams4">2v2 Teams (4P)</option>
                  <option value="teams6">3v3 Teams (6P)</option>
                  <option value="teams8">4v4 Teams (8P)</option>
                </select>
              </div>
              <div class="form-row">
                <label for="lan-color">Your Color</label>
                <select id="lan-color">
                  <option value="red">Red</option>
                  <option value="green">Green</option>
                  <option value="yellow">Yellow</option>
                  <option value="blue">Blue</option>
                  <option value="purple">Purple (5–8P)</option>
                  <option value="orange">Orange (6–8P)</option>
                  <option value="cyan">Cyan (7–8P)</option>
                  <option value="pink">Pink (8P)</option>
                </select>
              </div>
              <div class="form-row">
                <label for="lan-variant">Rule Preset</label>
                <select id="lan-variant">
                  <option value="classic" selected>Classic (4 Home)</option>
                  <option value="quick">Quick (2 Home)</option>
                  <option value="master">Master (Kill-to-Home)</option>
                  <option value="chaos">Chaos (2 Out, 1/6)</option>
                </select>
              </div>
              <div class="form-row">
                <label for="lan-timer">Turn Timer</label>
                <select id="lan-timer">
                  <option value="0">Off</option>
                  <option value="15">15 sec</option>
                  <option value="30" selected>30 sec</option>
                  <option value="45">45 sec</option>
                </select>
              </div>
            </div>
            <div class="checks-grid">
              <label class="check-row"><input id="lan-stars" type="checkbox" checked /><span>Safe Stars</span></label>
              <label class="check-row"><input id="lan-pairs" type="checkbox" /><span>Safe Pairs</span></label>
              <label class="check-row"><input id="lan-reroll" type="checkbox" /><span>1× Lucky Re-Roll</span></label>
              <label class="check-row"><input id="lan-podium" type="checkbox" /><span>Full Podium</span></label>
              <label class="check-row"><input id="lan-private" type="checkbox" /><span>Private Room</span></label>
            </div>
            <button id="host-lan-btn" class="primary">Create Party + Join Link</button>
          </div>
          <div class="lobby-qr-preview">
            <div id="lobby-card-qr-label" style="font-size:0.8rem;color:var(--muted);font-weight:600;">Quick Connect QR</div>
            <div class="qr-box" style="padding:6px;"><canvas id="lobby-card-qr" class="qr-canvas mini"></canvas></div>
            <div id="lobby-card-url" class="qr-url-text"></div>
          </div>
        </div>
      </div>

      <div id="tab-join" class="card tab-panel hidden">
        <h2>🔗 Join Multiplayer Party</h2>
        <p class="sub">Enter a 4-character Room Code or click an open party below. Requires the host's 4-digit PIN.</p>
        <div class="inline-form">
          <input id="join-code-input" type="text" maxlength="4" placeholder="ROOM CODE" />
          <button id="join-code-btn" class="primary">Join Party</button>
        </div>
        <div class="form-row">
          <label>Open Parties</label>
          <div id="rooms-list" class="rooms-list"><div class="room-meta">No open parties right now.</div></div>
        </div>
      </div>

      <div id="tab-local" class="card tab-panel hidden">
        <h2>👥 Pass &amp; Play (2–8 Seats, Same Device)</h2>
        <p class="sub">Play together on one screen, or mix Human players + AI Bots across up to 8 corners.</p>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <span style="font-size:0.82rem;color:var(--muted);font-weight:600;">Quick Preset:</span>
          <button type="button" class="small pp-preset" data-count="2">2 Players</button>
          <button type="button" class="small pp-preset" data-count="4">4 Players</button>
          <button type="button" class="small pp-preset" data-count="5">5 Players</button>
          <button type="button" class="small pp-preset" data-count="6">6 Players</button>
          <button type="button" class="small pp-preset" data-count="7">7 Players</button>
          <button type="button" class="small pp-preset" data-count="8">8 Players</button>
        </div>
        <div class="form-grid">
          <div class="form-row">
            <label for="local-variant">Rule Preset</label>
            <select id="local-variant">
              <option value="classic" selected>Classic (4 Home)</option>
              <option value="quick">Quick (2 Home)</option>
              <option value="master">Master (Kill-to-Home)</option>
              <option value="chaos">Chaos (2 Out, 1/6)</option>
            </select>
          </div>
          <div class="checks-grid" style="align-content:center;">
            <label class="check-row"><input id="local-teams" type="checkbox" /><span>Team Battle</span></label>
            <label class="check-row"><input id="local-podium" type="checkbox" /><span>Full Podium</span></label>
          </div>
        </div>
        <div id="pp-seats-list" class="pp-seats-grid"></div>
        <button id="start-local-btn" class="primary">Start Pass &amp; Play</button>
      </div>
    </section>

    <section id="game-view" class="hidden">
      <div class="game-layout">
        <div class="board-column">
          <div id="players-grid" class="players-grid"></div>

          <div class="ludo-board-wrap">
            <div id="ludo-grid" class="ludo-grid"></div>
            <svg id="ludo-radial-svg" class="radial-svg hidden" viewBox="0 0 1000 1000"></svg>
          </div>

          <div class="dice-bar">
            <div class="dice-wrap">
              <div id="dice-cube" class="dice-cube" title="Click to Roll (Space)">
                <div class="pip"></div><div class="pip"></div><div class="pip"></div>
                <div class="pip"></div><div class="pip on"></div><div class="pip"></div>
                <div class="pip"></div><div class="pip"></div><div class="pip"></div>
              </div>
              <div style="display:flex;flex-direction:column;gap:2px;">
                <strong id="turn-banner" style="font-size:1rem;">Red's Turn</strong>
                <span id="turn-sub" style="font-size:0.82rem;color:var(--muted);">Roll the dice!</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span id="turn-timer-pill" class="badge hidden">30s</span>
              <button id="reroll-btn" class="small warn-btn hidden">🍀 Re-Roll</button>
              <button id="pass-btn" class="small hidden">⏭ Pass Turn</button>
              <button id="roll-btn" class="primary">🎲 Roll Dice</button>
            </div>
          </div>
        </div>

        <aside class="sidebar">
          <div class="status-box">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span id="room-mode-title" style="font-weight:700;">Ludo Match</span>
              <span id="room-badge" class="badge">ROOM</span>
            </div>

            <div id="share-banner" class="share-banner hidden">
              <div id="share-title" style="font-weight:700;">📱 Share Link or Scan QR to Join</div>
              <div id="share-pin-box" class="host-pin-box hidden">
                <div class="host-pin-label">🔒 Host-Only Entry PIN</div>
                <div id="share-pin-digits" class="host-pin-digits">----</div>
                <div style="font-size:0.76rem;color:var(--muted);">Share this 4-digit PIN with friends joining your party</div>
              </div>
              <div class="qr-box"><canvas id="share-qr-canvas" class="qr-canvas"></canvas></div>
              <div id="share-url-text" class="qr-url-text"></div>
              <div id="share-ip-note" class="hidden" style="font-size:0.76rem;color:#fcd34d;"></div>
              <div id="share-ip-row" class="hidden" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;">
                <label for="share-ip-select" style="font-size:0.78rem;color:var(--muted);">Route:</label>
                <select id="share-ip-select" style="padding:4px 8px;font-size:0.8rem;max-width:260px;"></select>
              </div>
              <div style="display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;">
                <span>Code: <strong id="share-code" class="room-code"></strong></span>
                <button id="copy-link-btn" class="small primary">Copy Join Link</button>
                <button id="share-go-online-btn" class="small online-btn">🌍 Online Link</button>
              </div>
              <button id="fill-bots-btn" class="small primary hidden" style="width:100%;">🤖 Start Now (Fill Empty Seats with AI Bots)</button>
            </div>

            <div id="reclaim-banner" class="reclaim-banner hidden">
              <span>A player disconnected.</span>
              <button id="claim-seat-btn" class="small primary">⚡ Reclaim Seat</button>
            </div>

            <div class="controls-row">
              <button id="room-qr-btn" class="small hidden">📱 Share / PIN</button>
              <button id="undo-btn" class="small hidden">↶ Undo</button>
              <button id="rematch-btn" class="small primary hidden">↻ Rematch</button>
              <button id="leave-btn" class="small">← Main Menu</button>
            </div>
          </div>

          <div class="logs-box">
            <strong style="font-size:0.95rem;">Match Feed</strong>
            <div id="logs-scroll" class="logs-scroll"></div>
          </div>

          <div id="chat-box" class="chat-box hidden">
            <strong style="font-size:0.95rem;">Party Chat &amp; Reactions</strong>
            <div id="chat-log" class="chat-log"></div>
            <div class="emoji-bar">
              <button type="button" class="small emoji-btn" data-emoji="🎲">🎲</button>
              <button type="button" class="small emoji-btn" data-emoji="👍">👍</button>
              <button type="button" class="small emoji-btn" data-emoji="😂">😂</button>
              <button type="button" class="small emoji-btn" data-emoji="😮">😮</button>
              <button type="button" class="small emoji-btn" data-emoji="🔥">🔥</button>
              <button type="button" class="small emoji-btn" data-emoji="😭">😭</button>
            </div>
            <form id="chat-form" class="chat-form">
              <input id="chat-input" type="text" maxlength="200" placeholder="Say hello..." />
              <button type="submit" class="small">Send</button>
            </form>
          </div>
        </aside>
      </div>
    </section>
  </main>

  <div id="pin-modal" class="modal-backdrop hidden">
    <form id="pin-form" class="modal-card" style="max-width:380px;align-items:center;text-align:center;">
      <h3>🔒 Enter 4-Digit Host PIN</h3>
      <p id="pin-modal-sub">Ask the host for the 4-digit PIN displayed on their screen to join this party.</p>
      <div class="form-row" style="width:100%;text-align:left;">
        <label for="pin-name-input">Your Name</label>
        <input id="pin-name-input" type="text" maxlength="20" placeholder="Player" />
      </div>
      <input id="pin-input" class="pin-entry-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" placeholder="0000" required />
      <div id="pin-error-text" class="pin-error-text"></div>
      <div style="display:flex;gap:8px;width:100%;">
        <button id="pin-submit-btn" type="submit" class="primary" style="flex:1;">Join Game</button>
        <button id="pin-cancel-btn" type="button" style="flex:1;">Cancel</button>
      </div>
    </form>
  </div>

  <div id="custom-url-modal" class="modal-backdrop hidden">
    <form id="custom-url-form" class="modal-card" style="max-width:420px;">
      <h3>🌍 Custom / Immutable Public URL</h3>
      <p>Paste any permanent domain or forwarding URL pointing to this port.</p>
      <input id="custom-url-input" type="url" placeholder="https://ludo.yourdomain.com" />
      <div style="display:flex;gap:8px;">
        <button type="submit" class="primary" style="flex:1;">Use This URL</button>
        <button id="custom-url-clear-btn" type="button" class="danger">Clear</button>
        <button id="custom-url-cancel-btn" type="button">Cancel</button>
      </div>
    </form>
  </div>

  <div id="qr-modal" class="modal-backdrop hidden">
    <div class="modal-card" style="max-width:400px;align-items:center;text-align:center;">
      <h3 id="qr-modal-title">📱 Scan or Share Join Link</h3>
      <p id="qr-modal-sub">Switch Route to "Internet" for different networks, or "LAN" for same Wi-Fi.</p>
      <div id="qr-modal-pin-box" class="host-pin-box hidden">
        <div class="host-pin-label">🔒 Host-Only Entry PIN</div>
        <div id="qr-modal-pin-digits" class="host-pin-digits">----</div>
      </div>
      <div class="qr-box"><canvas id="qr-modal-canvas" class="qr-canvas"></canvas></div>
      <div id="qr-modal-url" class="qr-url-text"></div>
      <div id="qr-modal-ip-row" class="hidden" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;">
        <label for="qr-modal-ip-select" style="font-size:0.8rem;color:var(--muted);">Route:</label>
        <select id="qr-modal-ip-select" style="padding:4px 8px;font-size:0.82rem;max-width:280px;"></select>
      </div>
      <div style="display:flex;gap:8px;width:100%;flex-wrap:wrap;">
        <button id="qr-modal-online-btn" class="online-btn" style="flex:1;">🌍 Online Link</button>
        <button id="qr-modal-copy-btn" class="primary" style="flex:1;">Copy URL</button>
        <button id="close-qr-modal-btn" style="flex:1;">Close</button>
      </div>
    </div>
  </div>

  <div id="settings-modal" class="modal-backdrop hidden">
    <div class="modal-card">
      <h3>⚙ Ludo Settings</h3>
      <div class="form-row">
        <label for="opt-theme">Board Theme</label>
        <select id="opt-theme">
          <option value="classic">Classic Crisp White</option>
          <option value="wood">Warm Tournament Wood</option>
          <option value="midnight">Midnight Dark</option>
        </select>
      </div>
      <label class="check-row"><input id="opt-sound" type="checkbox" /><span>Sound Effects (Dice, Hop, Capture, Win)</span></label>
      <label class="check-row"><input id="opt-automove" type="checkbox" /><span>Auto-Move when only 1 token can move</span></label>
      <button id="close-settings-btn" class="primary">Done</button>
    </div>
  </div>

  <div id="help-modal" class="modal-backdrop hidden">
    <div class="modal-card">
      <h3>🎲 All-in-One Ludo Guide</h3>
      <ul>
        <li><strong>2 to 8 Players:</strong> 2–4P uses the Classic 15×15 Cross Board; 5–8P uses the 5/6/7/8-Arm Radial Star Board.</li>
        <li><strong>Classic / Quick / Master / Chaos:</strong> Quick needs 2 tokens Home (1 pre-deployed); Master requires 1 capture before entering Home; Chaos deploys 2 tokens immediately &amp; deploys on <code>1</code> or <code>6</code>.</li>
        <li><strong>Bun Online Pipeline:</strong> Uses Bun's built-in <code>Bun.udpSocket()</code> (UPnP/STUN), <code>Bun.serve</code> compressed WebSockets, <code>bunx localtunnel</code>, Cloudflare, and SSH fallbacks with live latency monitoring.</li>
        <li><strong>4-Digit Host PIN:</strong> Every multiplayer party requires the 4-digit PIN displayed only on the host's screen.</li>
      </ul>
      <button id="close-help-btn" class="primary">Got It</button>
    </div>
  </div>

  <div id="gameover-modal" class="modal-backdrop hidden">
    <div class="modal-card" style="max-width:420px;text-align:center;">
      <h3 id="gameover-title">🏆 Winner!</h3>
      <div id="gameover-standings" style="display:flex;flex-direction:column;gap:6px;text-align:left;max-height:260px;overflow-y:auto;"></div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
        <button id="gameover-rematch-btn" class="primary">↻ Play Rematch</button>
        <button id="gameover-lobby-btn">← Main Menu</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast hidden"></div>

  <script>
    (function () {
      const Ludo = (${createLudoEngine.toString()})();
      const {
        COLORS, COLOR_NAMES, COLOR_HEX, HOME_COL_BASE, HOME_GOAL,
        TRACK_COORDS_4, HOME_STRETCH_COORDS_4, getGlobalTile, isStartTile,
        isStarTile, getTeamOf, getPlayerFinishedCount, getControlledColor,
        getLegalMoves, getStandings,
      } = Ludo;
      const BASE_TITLE = "Bun Ludo";

      function stripTrailingSlashes(str) {
        let s = String(str || "").trim();
        while (s.endsWith("/")) s = s.slice(0, -1);
        return s;
      }

      const renderQrToCanvas = (function () {
        const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
        let gx = 1;
        for (let i = 0; i < 255; i++) { GF_EXP[i] = gx; GF_LOG[gx] = i; gx <<= 1; if (gx & 0x100) gx ^= 0x11d; }
        for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
        function gfMul(a, b) { return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]; }
        function rsGeneratorPoly(deg) {
          let poly = [1];
          for (let i = 0; i < deg; i++) {
            const next = new Array(poly.length + 1).fill(0), factor = GF_EXP[i];
            for (let j = 0; j < poly.length; j++) { next[j] ^= poly[j]; next[j + 1] ^= gfMul(poly[j], factor); }
            poly = next;
          }
          return poly;
        }
        function rsRemainder(data, ecLen) {
          const gen = rsGeneratorPoly(ecLen), res = new Uint8Array(data.length + ecLen);
          res.set(data, 0);
          for (let i = 0; i < data.length; i++) { const coef = res[i]; if (coef !== 0) for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], coef); }
          return res.slice(data.length);
        }
        const SPECS = [
          { ecBits: 0, size: 21, totalData: 16, blocks: 1, blockData: 16, ecPerBlock: 10, align: null },
          { ecBits: 0, size: 25, totalData: 28, blocks: 1, blockData: 28, ecPerBlock: 16, align: 18 },
          { ecBits: 0, size: 29, totalData: 44, blocks: 1, blockData: 44, ecPerBlock: 26, align: 22 },
          { ecBits: 0, size: 33, totalData: 64, blocks: 2, blockData: 32, ecPerBlock: 18, align: 26 },
          { ecBits: 0, size: 37, totalData: 86, blocks: 2, blockData: 43, ecPerBlock: 24, align: 30 },
          { ecBits: 0, size: 41, totalData: 108, blocks: 4, blockData: 27, ecPerBlock: 16, align: 34 },
          { ecBits: 1, size: 41, totalData: 136, blocks: 2, blockData: 68, ecPerBlock: 18, align: 34 },
        ];
        function getFormatBits(ecBits, mask) {
          const data = (ecBits << 3) | mask; let d = data << 10;
          for (let i = 14; i >= 10; i--) if (d & (1 << i)) d ^= 0x537 << (i - 10);
          return ((data << 10) | d) ^ 0x5412;
        }
        function maskFn(m, r, c) {
          if (m === 0) return (r + c) % 2 === 0;
          if (m === 1) return r % 2 === 0;
          if (m === 2) return c % 3 === 0;
          if (m === 3) return (r + c) % 3 === 0;
          if (m === 4) return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
          if (m === 5) return ((r * c) % 2) + ((r * c) % 3) === 0;
          if (m === 6) return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
          return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        }
        function penaltyScore(grid, size) {
          let score = 0;
          for (let r = 0; r < size; r++) { let run = 1; for (let c = 1; c < size; c++) { if (grid[r][c] === grid[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; } else run = 1; } }
          for (let c = 0; c < size; c++) { let run = 1; for (let r = 1; r < size; r++) { if (grid[r][c] === grid[r - 1][c]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; } else run = 1; } }
          for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) { const v = grid[r][c]; if (grid[r][c + 1] === v && grid[r + 1][c] === v && grid[r + 1][c + 1] === v) score += 3; }
          let dark = 0; for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (grid[r][c]) dark++;
          return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
        }
        function encodeQrMatrix(text) {
          const bytes = new TextEncoder().encode(String(text));
          let ver = null; for (let i = 0; i < SPECS.length; i++) if (bytes.length <= SPECS[i].totalData - 2) { ver = SPECS[i]; break; }
          if (!ver) return null;
          const bits = [];
          function pushBits(val, count) { for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1); }
          pushBits(4, 4); pushBits(bytes.length, 8);
          for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
          const termLen = Math.min(4, ver.totalData * 8 - bits.length);
          for (let i = 0; i < termLen; i++) bits.push(0);
          while (bits.length % 8 !== 0) bits.push(0);
          const dataBytes = []; for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; dataBytes.push(b); }
          const padBytes = [0xec, 0x11]; for (let pi = 0; dataBytes.length < ver.totalData; pi++) dataBytes.push(padBytes[pi % 2]);
          const dataBlocks = [], ecBlocks = [];
          for (let b = 0; b < ver.blocks; b++) { const slice = new Uint8Array(dataBytes.slice(b * ver.blockData, (b + 1) * ver.blockData)); dataBlocks.push(slice); ecBlocks.push(rsRemainder(slice, ver.ecPerBlock)); }
          const codewords = [];
          for (let i = 0; i < ver.blockData; i++) for (let b = 0; b < ver.blocks; b++) codewords.push(dataBlocks[b][i]);
          for (let i = 0; i < ver.ecPerBlock; i++) for (let b = 0; b < ver.blocks; b++) codewords.push(ecBlocks[b][i]);
          const size = ver.size, base = Array.from({ length: size }, () => new Uint8Array(size)), reserved = Array.from({ length: size }, () => new Uint8Array(size));
          function setFunc(r, c, val) { if (r >= 0 && r < size && c >= 0 && c < size) { base[r][c] = val ? 1 : 0; reserved[r][c] = 1; } }
          function drawFinder(topR, topC) {
            for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
              const r = topR + dr, c = topC + dc; if (r < 0 || r >= size || c < 0 || c >= size) continue;
              const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
              setFunc(r, c, inOuter && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) ? 1 : 0);
            }
          }
          drawFinder(0, 0); drawFinder(0, size - 7); drawFinder(size - 7, 0);
          if (ver.align !== null) for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFunc(ver.align + dr, ver.align + dc, Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0) ? 1 : 0);
          for (let i = 8; i < size - 8; i++) { if (!reserved[6][i]) setFunc(6, i, i % 2 === 0 ? 1 : 0); if (!reserved[i][6]) setFunc(i, 6, i % 2 === 0 ? 1 : 0); }
          setFunc(size - 8, 8, 1);
          for (let i = 0; i <= 8; i++) if (i !== 6) { reserved[8][i] = 1; reserved[i][8] = 1; }
          for (let i = 0; i < 8; i++) reserved[8][size - 1 - i] = 1;
          for (let i = 0; i < 7; i++) reserved[size - 1 - i][8] = 1;
          let bitIdx = 0, up = true; const totalBits = codewords.length * 8;
          for (let col = size - 1; col > 0; col -= 2) {
            if (col === 6) col--;
            for (let step = 0; step < size; step++) {
              const r = up ? size - 1 - step : step;
              for (let dc = 0; dc < 2; dc++) { const c = col - dc; if (!reserved[r][c] && bitIdx < totalBits) { base[r][c] = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1; bitIdx++; } }
            }
            up = !up;
          }
          let bestGrid = null, bestScore = Infinity;
          for (let m = 0; m < 8; m++) {
            const g = Array.from({ length: size }, (_, r) => base[r].slice());
            for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!reserved[r][c] && maskFn(m, r, c)) g[r][c] ^= 1;
            const fmt = getFormatBits(ver.ecBits, m), topLeftCoords = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
            for (let i = 0; i < 15; i++) { const bit = (fmt >> (14 - i)) & 1; const [r1, c1] = topLeftCoords[i]; g[r1][c1] = bit; if (i < 7) g[size - 1 - i][8] = bit; else g[8][size - 15 + i] = bit; }
            const sc = penaltyScore(g, size); if (sc < bestScore) { bestScore = sc; bestGrid = g; }
          }
          return { grid: bestGrid, size };
        }
        return function (canvas, text, targetSizePx = 220) {
          if (!canvas) return;
          const ctx = canvas.getContext("2d"), qr = encodeQrMatrix(text);
          if (!qr) { canvas.width = 180; canvas.height = 180; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 180, 180); ctx.fillStyle = "#0f172a"; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "center"; ctx.fillText("URL too long", 90, 90); return; }
          const quiet = 4, full = qr.size + quiet * 2, scale = Math.max(4, Math.floor(targetSizePx / full)), px = full * scale;
          canvas.width = px; canvas.height = px; ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, px, px); ctx.fillStyle = "#0f172a";
          for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.grid[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        };
      })();

      function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
        fallbackCopy(text);
      }
      function fallbackCopy(text) {
        const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.left = "-9999px";
        document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); } catch {} document.body.removeChild(ta);
      }

      document.querySelectorAll(".mode-tab").forEach((tabBtn) => {
        tabBtn.addEventListener("click", () => {
          document.querySelectorAll(".mode-tab").forEach((b) => b.classList.remove("active"));
          document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
          tabBtn.classList.add("active");
          document.getElementById(tabBtn.dataset.tab).classList.remove("hidden");
        });
      });

      function syncColorOptionsForMode(playerSelId, colorSelId) {
        const val = document.getElementById(playerSelId).value;
        const count = val === "teams4" ? 4 : val === "teams6" ? 6 : val === "teams8" ? 8 : Number(val);
        const maxAllowed = count <= 4 ? 4 : count;
        const colorSel = document.getElementById(colorSelId);
        for (let i = 0; i < colorSel.options.length; i++) colorSel.options[i].disabled = i >= maxAllowed;
        if (colorSel.selectedIndex >= maxAllowed) colorSel.value = "red";
      }
      document.getElementById("ai-players").addEventListener("change", () => syncColorOptionsForMode("ai-players", "ai-color"));
      document.getElementById("lan-players").addEventListener("change", () => syncColorOptionsForMode("lan-players", "lan-color"));
      syncColorOptionsForMode("ai-players", "ai-color");
      syncColorOptionsForMode("lan-players", "lan-color");

      const ppSeatsContainer = document.getElementById("pp-seats-list");
      for (let i = 0; i < COLORS.length; i++) {
        const c = COLORS[i];
        const defType = i === 0 || i === 2 ? "human" : "off";
        const row = document.createElement("div");
        row.className = "seat-config-row";
        row.innerHTML =
          '<strong style="color:var(--' + c + ');">' + COLOR_NAMES[c] + '</strong>' +
          '<select id="pp-type-' + c + '" class="small">' +
            '<option value="human"' + (defType === "human" ? " selected" : "") + '>Human</option>' +
            '<option value="ai">AI Bot</option>' +
            '<option value="off"' + (defType === "off" ? " selected" : "") + '>Off</option>' +
          '</select>' +
          '<input id="pp-name-' + c + '" type="text" value="' + COLOR_NAMES[c] + '" maxlength="16" />';
        ppSeatsContainer.appendChild(row);
      }

      document.querySelectorAll(".pp-preset").forEach((btn) => {
        btn.addEventListener("click", () => {
          const count = Number(btn.dataset.count);
          if (count === 2) {
            COLORS.forEach((c) => { document.getElementById("pp-type-" + c).value = (c === "red" || c === "yellow") ? "human" : "off"; });
          } else {
            COLORS.forEach((c, idx) => { document.getElementById("pp-type-" + c).value = idx < count ? "human" : "off"; });
          }
        });
      });

      const defaultSettings = { theme: "classic", sound: true, autoMove: true };
      let settings = { ...defaultSettings };
      try { const saved = JSON.parse(localStorage.getItem("bunLudoSettings") || "null"); if (saved) settings = { ...defaultSettings, ...saved }; } catch {}

      function applySettings() {
        document.body.className = settings.theme === "classic" ? "" : "board-" + settings.theme;
        document.getElementById("opt-theme").value = settings.theme;
        document.getElementById("opt-sound").checked = settings.sound;
        document.getElementById("opt-automove").checked = settings.autoMove;
        localStorage.setItem("bunLudoSettings", JSON.stringify(settings));
        if (currentGame && currentGame.state.boardArms > 4) renderRadialBoard();
      }

      let audioCtx = null;
      function playTone(freq, dur, delay = 0, gainVal = 0.12) {
        if (!settings.sound) return;
        try {
          if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
          if (audioCtx.state === "suspended") audioCtx.resume();
          const t = audioCtx.currentTime + delay, osc = audioCtx.createOscillator(), g = audioCtx.createGain();
          osc.connect(g); g.connect(audioCtx.destination);
          osc.frequency.setValueAtTime(freq, t); g.gain.setValueAtTime(gainVal, t);
          g.gain.exponentialRampToValueAtTime(0.001, t + dur); osc.start(t); osc.stop(t + dur);
        } catch {}
      }

      function playSound(type) {
        if (type === "dice") { playTone(180, 0.04, 0, 0.08); playTone(260, 0.04, 0.06, 0.08); playTone(340, 0.05, 0.12, 0.08); }
        else if (type === "capture") { playTone(440, 0.08, 0, 0.14); playTone(220, 0.16, 0.07, 0.16); }
        else if (type === "home") { playTone(523, 0.09, 0, 0.12); playTone(659, 0.09, 0.08, 0.12); playTone(784, 0.16, 0.16, 0.14); }
        else if (type === "win") { playTone(523, 0.12, 0, 0.14); playTone(659, 0.12, 0.1, 0.14); playTone(784, 0.12, 0.2, 0.14); playTone(1046, 0.3, 0.3, 0.16); }
        else playTone(360, 0.07, 0, 0.1);
      }

      const DICE_PIPS = { 1: [0,0,0,0,1,0,0,0,0], 2: [1,0,0,0,0,0,0,0,1], 3: [1,0,0,0,1,0,0,0,1], 4: [1,0,1,0,0,0,1,0,1], 5: [1,0,1,0,1,0,1,0,1], 6: [1,0,1,1,0,1,1,0,1] };
      function drawDiceFace(val) {
        const cube = document.getElementById("dice-cube"), pips = DICE_PIPS[val || 1];
        cube.classList.toggle("six", val === 6);
        for (let i = 0; i < 9; i++) cube.children[i].classList.toggle("on", !!pips[i]);
      }

      let clientId = sessionStorage.getItem("bunLudoClientId") || "";
      const nameInput = document.getElementById("player-name");
      nameInput.value = localStorage.getItem("bunLudoName") || ("Player-" + Math.floor(100 + Math.random() * 900));
      nameInput.addEventListener("change", () => localStorage.setItem("bunLudoName", nameInput.value.trim() || "Player"));

      let ws = null, pendingWsQueue = [], lanEntries = [], tunnelState = { status: "idle", url: null, provider: null, note: null, message: null, error: null };
      let selectedRouteIdx = 0, currentGame = null, pendingPinRoomId = null, diceRollAnimTimer = null, turnTimerInterval = null, autoMoveTimer = null, pingInterval = null;

      const connBadge = document.getElementById("conn-badge"), pingBadge = document.getElementById("ping-badge"), internetBadge = document.getElementById("internet-badge");
      const lobbyView = document.getElementById("lobby-view"), gameView = document.getElementById("game-view");
      const qrModal = document.getElementById("qr-modal"), pinModal = document.getElementById("pin-modal");
      const pinInput = document.getElementById("pin-input"), pinNameInput = document.getElementById("pin-name-input"), pinErrorText = document.getElementById("pin-error-text");
      const customUrlModal = document.getElementById("custom-url-modal"), gameOverModal = document.getElementById("gameover-modal");

      function showToast(msg) {
        const t = document.getElementById("toast"); t.textContent = msg; t.classList.remove("hidden");
        clearTimeout(showToast._timer); showToast._timer = setTimeout(() => t.classList.add("hidden"), 3200);
      }
      function sendWs(payload) {
        if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(payload)); return true; }
        pendingWsQueue.push(payload); showToast("Sending once connected..."); return false;
      }
      function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
      window.onerror = function (msg) { showToast("Error: " + msg); };

      function getAllRoutes() {
        const routes = [];
        if (tunnelState.status === "active" && tunnelState.url) routes.push({ label: "🌍 Internet (" + (tunnelState.provider || "Online") + ")", url: tunnelState.url });
        for (const e of lanEntries) routes.push({ label: "📶 LAN (" + e.iface + ")", url: e.url });
        if (routes.length === 0) routes.push({ label: "Local", url: location.origin });
        return routes;
      }
      function getActiveBaseUrl() { const r = getAllRoutes(); return r[selectedRouteIdx] ? r[selectedRouteIdx].url : r[0].url; }
      function getJoinUrl(roomId = null) { const base = getActiveBaseUrl(); return roomId ? base + "/?room=" + roomId : base; }

      function openPinPrompt(roomId, hostName, errMsg = "") {
        pendingPinRoomId = roomId;
        document.getElementById("pin-modal-sub").textContent = "Enter the 4-digit PIN displayed on " + (hostName || "the host") + "'s screen to join party " + roomId + ".";
        pinNameInput.value = nameInput.value.trim() || "Player";
        pinErrorText.textContent = errMsg;
        if (!errMsg) pinInput.value = "";
        pinModal.classList.remove("hidden");
        if (window.__loadingDone) setTimeout(() => { pinInput.focus(); pinInput.select(); }, 30);
      }

      pinInput.addEventListener("input", () => { pinInput.value = pinInput.value.replace(/[^0-9]/g, "").slice(0, 4); });
      document.getElementById("pin-form").addEventListener("submit", (e) => {
        e.preventDefault();
        if (!pendingPinRoomId) return;
        const pin = pinInput.value.trim();
        if (pin.length !== 4) { pinErrorText.textContent = "Please enter all 4 digits."; return; }
        const chosenName = pinNameInput.value.trim() || nameInput.value.trim() || "Player";
        nameInput.value = chosenName; localStorage.setItem("bunLudoName", chosenName);
        pinErrorText.textContent = "";
        sendWs({ type: "join_room", roomId: pendingPinRoomId, pin, name: chosenName });
      });
      document.getElementById("pin-cancel-btn").addEventListener("click", () => {
        pendingPinRoomId = null; pinModal.classList.add("hidden");
        const url = new URL(location.href); if (url.searchParams.has("room")) { url.searchParams.delete("room"); history.replaceState(null, "", url.toString()); }
      });

      function updateTunnelUi() {
        const btn = document.getElementById("toggle-tunnel-btn"), cancelBtn = document.getElementById("cancel-tunnel-btn");
        const statusText = document.getElementById("tunnel-status-text"), noteText = document.getElementById("tunnel-note-text");
        const shareBtn = document.getElementById("share-go-online-btn"), modalBtn = document.getElementById("qr-modal-online-btn");

        if (tunnelState.status === "active" && tunnelState.url) {
          internetBadge.classList.remove("hidden"); internetBadge.textContent = "🌍 " + (tunnelState.provider || "Online") + " Active";
          statusText.innerHTML = 'Live via <strong>' + escapeHtml(tunnelState.provider || "Online") + '</strong>: <strong style="color:#38bdf8;">' + escapeHtml(tunnelState.url) + '</strong>';
          if (tunnelState.note) { noteText.textContent = tunnelState.note; noteText.classList.remove("hidden"); } else noteText.classList.add("hidden");
          btn.textContent = "↻ Repair / New Link"; btn.classList.remove("online-btn", "danger"); btn.disabled = false;
          cancelBtn.classList.remove("hidden"); cancelBtn.textContent = "Stop";
          shareBtn.classList.remove("hidden"); shareBtn.textContent = "↻ New Link"; shareBtn.disabled = false;
          modalBtn.textContent = "↻ New Link"; modalBtn.disabled = false;
        } else if (tunnelState.status === "starting") {
          internetBadge.classList.add("hidden"); noteText.classList.add("hidden");
          statusText.textContent = tunnelState.message || "Running Bun network checks...";
          btn.textContent = "⏳ Connecting..."; btn.disabled = true; cancelBtn.classList.remove("hidden"); cancelBtn.textContent = "✕ Cancel";
          shareBtn.textContent = "⏳ Connecting..."; shareBtn.disabled = true; modalBtn.textContent = "⏳ Connecting..."; modalBtn.disabled = true;
        } else {
          internetBadge.classList.add("hidden"); noteText.classList.add("hidden");
          statusText.textContent = tunnelState.error ? ("Online check failed: " + tunnelState.error + " (Use LAN Wi-Fi, Retry, or Custom URL)") : "LAN / Wi-Fi ready. Click Enable Online Link to run Bun network pipeline.";
          btn.textContent = tunnelState.error ? "↻ Retry Online Link" : "🌍 Enable Online Link";
          btn.classList.add("online-btn"); btn.classList.remove("danger"); btn.disabled = false;
          cancelBtn.classList.add("hidden");
          shareBtn.classList.remove("hidden"); shareBtn.textContent = "🌍 Online Link"; shareBtn.disabled = false;
          modalBtn.textContent = "🌍 Online Link"; modalBtn.disabled = false;
        }
      }

      function requestOnlineOrRepair() {
        if (tunnelState.status === "active") sendWs({ type: "repair_tunnel" });
        else if (tunnelState.status !== "starting") sendWs({ type: "start_tunnel" });
      }
      document.getElementById("toggle-tunnel-btn").addEventListener("click", requestOnlineOrRepair);
      document.getElementById("cancel-tunnel-btn").addEventListener("click", () => sendWs({ type: "stop_tunnel" }));
      document.getElementById("share-go-online-btn").addEventListener("click", requestOnlineOrRepair);
      document.getElementById("qr-modal-online-btn").addEventListener("click", requestOnlineOrRepair);

      document.getElementById("custom-url-btn").addEventListener("click", () => { document.getElementById("custom-url-input").value = tunnelState.url || ""; customUrlModal.classList.remove("hidden"); });
      document.getElementById("custom-url-cancel-btn").addEventListener("click", () => customUrlModal.classList.add("hidden"));
      document.getElementById("custom-url-clear-btn").addEventListener("click", () => { sendWs({ type: "set_custom_url", url: "" }); customUrlModal.classList.add("hidden"); });
      document.getElementById("custom-url-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const val = stripTrailingSlashes(document.getElementById("custom-url-input").value);
        if (!val) return;
        sendWs({ type: "set_custom_url", url: val });
        customUrlModal.classList.add("hidden");
      });

      function updateLobbyQr() {
        const url = getJoinUrl(null);
        renderQrToCanvas(document.getElementById("lobby-card-qr"), url, 150);
        document.getElementById("lobby-card-url").textContent = url;
        document.getElementById("lobby-card-qr-label").textContent = tunnelState.status === "active" ? "🌍 Network-Wide QR" : "📶 Quick Connect QR (LAN)";
      }
      function updateShareQr() {
        if (!currentGame) return;
        const routes = getAllRoutes(); if (selectedRouteIdx >= routes.length) selectedRouteIdx = 0;
        const url = getJoinUrl(currentGame.roomId);
        renderQrToCanvas(document.getElementById("share-qr-canvas"), url, 210);
        document.getElementById("share-url-text").textContent = url;
        const noteEl = document.getElementById("share-ip-note");
        if (tunnelState.status === "active" && tunnelState.note && selectedRouteIdx === 0) {
          noteEl.textContent = tunnelState.note; noteEl.classList.remove("hidden");
        } else noteEl.classList.add("hidden");

        const ipRow = document.getElementById("share-ip-row"), ipSel = document.getElementById("share-ip-select");
        if (routes.length > 1) {
          ipRow.classList.remove("hidden");
          ipSel.innerHTML = routes.map((r, i) => '<option value="' + i + '"' + (i === selectedRouteIdx ? " selected" : "") + ">" + escapeHtml(r.label + " — " + r.url) + "</option>").join("");
        } else ipRow.classList.add("hidden");
      }
      function openQrModalFor(roomId = null) {
        const routes = getAllRoutes(); if (selectedRouteIdx >= routes.length) selectedRouteIdx = 0;
        const url = getJoinUrl(roomId);
        document.getElementById("qr-modal-title").textContent = roomId ? "📱 Share or Scan Party " + roomId : "📱 Share or Scan Ludo Link";
        renderQrToCanvas(document.getElementById("qr-modal-canvas"), url, 210);
        document.getElementById("qr-modal-url").textContent = url;
        const pinBox = document.getElementById("qr-modal-pin-box");
        if (currentGame && currentGame.hostPin) { pinBox.classList.remove("hidden"); document.getElementById("qr-modal-pin-digits").textContent = currentGame.hostPin; }
        else pinBox.classList.add("hidden");
        const ipRow = document.getElementById("qr-modal-ip-row"), ipSel = document.getElementById("qr-modal-ip-select");
        if (routes.length > 1) {
          ipRow.classList.remove("hidden");
          ipSel.innerHTML = routes.map((r, i) => '<option value="' + i + '"' + (i === selectedRouteIdx ? " selected" : "") + ">" + escapeHtml(r.label + " — " + r.url) + "</option>").join("");
        } else ipRow.classList.add("hidden");
        qrModal.classList.remove("hidden");
      }

      document.getElementById("share-ip-select").addEventListener("change", (e) => { selectedRouteIdx = Number(e.target.value) || 0; updateShareQr(); updateLobbyQr(); });
      document.getElementById("qr-modal-ip-select").addEventListener("change", (e) => { selectedRouteIdx = Number(e.target.value) || 0; openQrModalFor(currentGame ? currentGame.roomId : null); updateLobbyQr(); if (currentGame) updateShareQr(); });

      fetch("/api/info").then((r) => r.json()).then((data) => {
        if (Array.isArray(data.lanEntries) && data.lanEntries.length) lanEntries = data.lanEntries;
        if (data.tunnel) tunnelState = data.tunnel;
        selectedRouteIdx = 0; renderLanUrls(); updateTunnelUi(); updateLobbyQr();
      }).catch(() => { renderLanUrls(); updateLobbyQr(); });

      function connectWs() {
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(proto + "//" + location.host + "/ws");
        ws.addEventListener("open", () => {
          connBadge.textContent = "Connected"; connBadge.classList.remove("offline");
          ws.send(JSON.stringify({ type: "hello", clientId, name: nameInput.value.trim() || "Player" }));
          while (pendingWsQueue.length > 0) ws.send(JSON.stringify(pendingWsQueue.shift()));
          const params = new URLSearchParams(location.search);
          const roomParam = currentGame ? currentGame.roomId : params.get("room");
          if (roomParam) ws.send(JSON.stringify({ type: "join_room", roomId: roomParam, name: nameInput.value.trim() || "Player" }));

          clearInterval(pingInterval);
          pingInterval = setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          }, 12000);
          setTimeout(() => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", ts: Date.now() })); }, 300);
        });
        ws.addEventListener("close", () => {
          clearInterval(pingInterval);
          connBadge.textContent = "Reconnecting..."; connBadge.classList.add("offline");
          pingBadge.classList.add("hidden");
          setTimeout(connectWs, 1200);
        });
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === "pong") {
            const ms = Math.max(1, Date.now() - Number(msg.ts || Date.now()));
            pingBadge.classList.remove("hidden", "ping-warn");
            if (ms > 180) pingBadge.classList.add("ping-warn");
            pingBadge.textContent = ms + "ms";
          } else if (msg.type === "welcome") {
            clientId = msg.clientId; sessionStorage.setItem("bunLudoClientId", clientId);
            if (Array.isArray(msg.lanEntries) && msg.lanEntries.length) lanEntries = msg.lanEntries;
            if (msg.tunnel) tunnelState = msg.tunnel;
            selectedRouteIdx = 0; renderLanUrls(); updateTunnelUi(); updateLobbyQr(); if (currentGame) updateShareQr();
          } else if (msg.type === "tunnel_status") {
            const prevUrl = tunnelState.url; tunnelState = msg.tunnel;
            if (tunnelState.status === "active" && tunnelState.url !== prevUrl) { selectedRouteIdx = 0; showToast("Online link ready (" + tunnelState.provider + "): " + tunnelState.url); }
            else if (tunnelState.status === "error" && tunnelState.error) showToast("Online checks finished — LAN Wi-Fi works!");
            renderLanUrls(); updateTunnelUi(); updateLobbyQr(); if (currentGame) updateShareQr();
            if (!qrModal.classList.contains("hidden")) openQrModalFor(currentGame ? currentGame.roomId : null);
          } else if (msg.type === "pin_required") { openPinPrompt(msg.roomId, msg.hostName, ""); }
          else if (msg.type === "pin_error") { openPinPrompt(msg.roomId, msg.hostName, msg.message || "Incorrect PIN."); }
          else if (msg.type === "rooms_list") { renderRoomsList(msg.rooms || []); }
          else if (msg.type === "game_state") { pendingPinRoomId = null; pinModal.classList.add("hidden"); handleGameState(msg); }
          else if (msg.type === "chat") { appendChat(msg); }
          else if (msg.type === "error") { showToast(msg.message); }
        });
      }

      function renderLanUrls() {
        const container = document.getElementById("lan-urls-container");
        container.innerHTML = getAllRoutes().map((r) => '<span class="lan-url-pill">' + escapeHtml(r.url) + ' <button class="small" data-copy="' + escapeHtml(r.url) + '" style="padding:2px 6px;font-size:0.74rem;">Copy</button></span>').join("");
        container.querySelectorAll("button[data-copy]").forEach((btn) => btn.addEventListener("click", () => { copyText(btn.dataset.copy); showToast("Copied URL!"); }));
      }

      function renderRoomsList(rooms) {
        const el = document.getElementById("rooms-list");
        if (!rooms.length) { el.innerHTML = '<div class="room-meta">No open parties right now.</div>'; return; }
        el.innerHTML = rooms.map((r) => {
          const tag = r.teamMode ? (r.maxPlayers / 2 + "v" + r.maxPlayers / 2 + " Teams") : (r.maxPlayers + "P");
          const label = r.status === "waiting" ? "🔒 Join" : "🔒 Spectate";
          return '<div class="room-item"><div><div><span class="room-code">' + r.roomId + '</span> — ' + escapeHtml(r.hostName) + '</div><div class="room-meta">' + r.variant.toUpperCase() + ' • ' + tag + ' • ' + r.filledCount + '/' + r.maxPlayers + ' joined • PIN required</div></div><button class="small primary" data-join="' + r.roomId + '">' + label + '</button></div>';
        }).join("");
        el.querySelectorAll("button[data-join]").forEach((btn) => btn.addEventListener("click", () => sendWs({ type: "join_room", roomId: btn.dataset.join, name: nameInput.value.trim() || "Player" })));
      }

      // =========================================================================
      // BOARD 1: CLASSIC 15x15 GRID (2-4 PLAYERS)
      // =========================================================================
      const trackLookup4 = new Map();
      TRACK_COORDS_4.forEach((rc, idx) => trackLookup4.set(rc[0] + "," + rc[1], idx));
      const stretchLookup4 = new Map();
      for (let i = 0; i < 4; i++) {
        const c = COLORS[i];
        HOME_STRETCH_COORDS_4[c].forEach((rc, idx) => stretchLookup4.set(rc[0] + "," + rc[1], { color: c, step: idx }));
      }

      function buildClassic4BoardDom() {
        const grid = document.getElementById("ludo-grid");
        grid.innerHTML = "";
        for (let i = 0; i < 4; i++) {
          const c = COLORS[i], yard = document.createElement("div"); yard.className = "yard " + c;
          const inner = document.createElement("div"); inner.className = "yard-inner";
          for (let k = 0; k < 4; k++) { const slot = document.createElement("div"); slot.className = "yard-slot"; slot.id = "yard-" + c + "-" + k; inner.appendChild(slot); }
          yard.appendChild(inner); grid.appendChild(yard);
        }

        const center = document.createElement("div"); center.className = "center-home";
        center.innerHTML =
          '<svg viewBox="0 0 100 100">' +
          '<polygon points="0,0 50,50 0,100" fill="#ef4444" stroke="#334155" stroke-width="1"/>' +
          '<polygon points="0,0 100,0 50,50" fill="#22c55e" stroke="#334155" stroke-width="1"/>' +
          '<polygon points="100,0 100,100 50,50" fill="#eab308" stroke="#334155" stroke-width="1"/>' +
          '<polygon points="0,100 50,50 100,100" fill="#3b82f6" stroke="#334155" stroke-width="1"/>' +
          '<circle cx="50" cy="50" r="14" fill="#ffffff" stroke="#334155" stroke-width="1.5"/>' +
          '<text x="50" y="55" text-anchor="middle" font-size="14">👑</text></svg>' +
          '<span id="home-cnt-red" class="home-count red"></span>' +
          '<span id="home-cnt-green" class="home-count green"></span>' +
          '<span id="home-cnt-yellow" class="home-count yellow"></span>' +
          '<span id="home-cnt-blue" class="home-count blue"></span>';
        grid.appendChild(center);

        for (let r = 0; r < 15; r++) {
          for (let c = 0; c < 15; c++) {
            if ((r < 6 && c < 6) || (r < 6 && c > 8) || (r > 8 && c > 8) || (r > 8 && c < 6) || (r >= 6 && r <= 8 && c >= 6 && c <= 8)) continue;
            const cell = document.createElement("div"); cell.className = "l-cell";
            cell.style.gridRow = String(r + 1); cell.style.gridColumn = String(c + 1);
            const tIdx = trackLookup4.get(r + "," + c);
            if (tIdx !== undefined) {
              cell.id = "track-" + tIdx;
              if (tIdx === 0) { cell.classList.add("start-red"); cell.innerHTML = '<span class="cell-icon">→</span>'; }
              else if (tIdx === 13) { cell.classList.add("start-green"); cell.innerHTML = '<span class="cell-icon">↓</span>'; }
              else if (tIdx === 26) { cell.classList.add("start-yellow"); cell.innerHTML = '<span class="cell-icon">←</span>'; }
              else if (tIdx === 39) { cell.classList.add("start-blue"); cell.innerHTML = '<span class="cell-icon">↑</span>'; }
              else if (isStarTile(4, tIdx)) { cell.classList.add("star-cell"); cell.innerHTML = '<span class="cell-icon">★</span>'; }
            } else {
              const st = stretchLookup4.get(r + "," + c);
              if (st) { cell.id = "stretch-" + st.color + "-" + st.step; cell.classList.add("home-" + st.color); }
            }
            const layer = document.createElement("div"); layer.className = "tokens-layer"; cell.appendChild(layer);
            grid.appendChild(cell);
          }
        }
      }

      function renderClassic4Tokens(st, movableSet) {
        document.querySelectorAll(".l-cell").forEach((el) => { el.classList.remove("has-movable"); el.onclick = null; });
        document.querySelectorAll(".tokens-layer").forEach((el) => { el.innerHTML = ""; el.classList.remove("multi"); });
        for (let i = 0; i < 4; i++) {
          const c = COLORS[i];
          for (let k = 0; k < 4; k++) { const ys = document.getElementById("yard-" + c + "-" + k); if (ys) ys.innerHTML = ""; }
          const hc = document.getElementById("home-cnt-" + c);
          if (hc) { const done = getPlayerFinishedCount(st, c); hc.textContent = st.activeColors.includes(c) && done > 0 ? String(done) : ""; }
        }

        const cellGroups = new Map();
        for (const c of st.activeColors) {
          for (let i = 0; i < 4; i++) {
            const prog = st.tokens[c][i]; if (prog === HOME_GOAL) continue;
            const isMovable = movableSet.has(c + ":" + i);
            const tokenEl = document.createElement("div");
            tokenEl.className = "token " + c + (isMovable ? " movable" : "");
            if (isMovable) tokenEl.addEventListener("click", (e) => { e.stopPropagation(); sendWs({ type: "move_token", tokenIndex: i }); });

            if (prog === -1) {
              const slot = document.getElementById("yard-" + c + "-" + i); if (slot) slot.appendChild(tokenEl);
            } else if (prog < HOME_COL_BASE) {
              const cell = document.getElementById("track-" + getGlobalTile(st, c, prog));
              if (cell) {
                if (isMovable) { cell.classList.add("has-movable"); cell.onclick = () => sendWs({ type: "move_token", tokenIndex: i }); }
                const layer = cell.querySelector(".tokens-layer"); if (!cellGroups.has(layer)) cellGroups.set(layer, []); cellGroups.get(layer).push(tokenEl);
              }
            } else {
              const cell = document.getElementById("stretch-" + c + "-" + (prog - HOME_COL_BASE));
              if (cell) {
                if (isMovable) { cell.classList.add("has-movable"); cell.onclick = () => sendWs({ type: "move_token", tokenIndex: i }); }
                const layer = cell.querySelector(".tokens-layer"); if (!cellGroups.has(layer)) cellGroups.set(layer, []); cellGroups.get(layer).push(tokenEl);
              }
            }
          }
        }
        for (const [layer, list] of cellGroups.entries()) {
          if (list.length > 1) layer.classList.add("multi");
          for (const t of list) layer.appendChild(t);
        }
      }

      // =========================================================================
      // BOARD 2: DYNAMIC 5, 6, 7, 8-PLAYER RADIAL STAR SVG BOARD
      // =========================================================================
      const RADIAL_PARAMS = {
        5: { cell: 43, innerR: 136, yardR: 320, yardRad: 56 },
        6: { cell: 40, innerR: 148, yardR: 332, yardRad: 52 },
        7: { cell: 37, innerR: 162, yardR: 342, yardRad: 46 },
        8: { cell: 34, innerR: 172, yardR: 350, yardRad: 42 },
      };

      function getRadialGeometry(N) {
        const cfg = RADIAL_PARAMS[N], { cell, innerR, yardR, yardRad } = cfg;
        const trackPts = new Array(13 * N), stretchPts = {}, yardSlots = {}, polyVerts = [];
        function armPt(k, d, lane) {
          const theta = (2 * Math.PI * k) / N - Math.PI / 2, ux = Math.cos(theta), uy = Math.sin(theta), vx = -Math.sin(theta), vy = Math.cos(theta), r = innerR + (d + 0.5) * cell;
          return { x: 500 + r * ux + lane * cell * vx, y: 500 + r * uy + lane * cell * vy, deg: (theta * 180) / Math.PI + 90 };
        }
        const vertR = innerR / Math.cos(Math.PI / N);
        for (let k = 0; k < N; k++) {
          const phi = (2 * Math.PI * k) / N - Math.PI / 2 - Math.PI / N;
          polyVerts.push({ x: 500 + vertR * Math.cos(phi), y: 500 + vertR * Math.sin(phi) });
          const baseIdx = k * 13;
          for (let i = 0; i < 5; i++) trackPts[baseIdx + i] = armPt(k, 4 - i, 1);
          const nextK = (k + 1) % N;
          for (let i = 0; i < 6; i++) trackPts[baseIdx + 5 + i] = armPt(nextK, i, -1);
          trackPts[baseIdx + 11] = armPt(nextK, 5, 0); trackPts[baseIdx + 12] = armPt(nextK, 5, 1);
          const c = COLORS[k]; stretchPts[c] = []; for (let s = 0; s < 5; s++) stretchPts[c].push(armPt(k, 4 - s, 0));
          const yAngle = (2 * Math.PI * k) / N - Math.PI / 2 - Math.PI / N, yx = 500 + yardR * Math.cos(yAngle), yy = 500 + yardR * Math.sin(yAngle), off = yardRad * 0.4;
          yardSlots[c] = { cx: yx, cy: yy, rad: yardRad, slots: [{ x: yx - off, y: yy - off }, { x: yx + off, y: yy - off }, { x: yx - off, y: yy + off }, { x: yx + off, y: yy + off }] };
        }
        return { N, cell, innerR, trackPts, stretchPts, yardSlots, polyVerts };
      }

      function renderRadialBoard() {
        const st = currentGame.state, N = st.boardArms, geo = getRadialGeometry(N), svg = document.getElementById("ludo-radial-svg"), half = geo.cell / 2;
        const isDarkTheme = settings.theme === "midnight", isWoodTheme = settings.theme === "wood";
        const cellFill = isDarkTheme ? "#1e293b" : isWoodTheme ? "#fdf3e1" : "#ffffff";
        const starFill = isDarkTheme ? "#273449" : isWoodTheme ? "#f3e0be" : "#f1f5f9";
        const strokeCol = isDarkTheme ? "#334155" : isWoodTheme ? "#c29a61" : "#94a3b8";

        let html = "";
        for (let k = 0; k < N; k++) {
          const c = COLORS[k], hex = COLOR_HEX[c], y = geo.yardSlots[c], active = st.activeColors.includes(c);
          html += '<circle cx="' + y.cx.toFixed(1) + '" cy="' + y.cy.toFixed(1) + '" r="' + (y.rad + 8) + '" fill="' + hex + '" opacity="' + (active ? "0.95" : "0.28") + '" stroke="#0f172a" stroke-width="2"/>';
          html += '<circle cx="' + y.cx.toFixed(1) + '" cy="' + y.cy.toFixed(1) + '" r="' + (y.rad - 4) + '" fill="' + cellFill + '" stroke="' + strokeCol + '" stroke-width="1.5"/>';
          for (const sl of y.slots) html += '<circle cx="' + sl.x.toFixed(1) + '" cy="' + sl.y.toFixed(1) + '" r="' + (geo.cell * 0.34).toFixed(1) + '" fill="' + starFill + '" stroke="' + strokeCol + '" stroke-width="1.5"/>';
        }
        for (let i = 0; i < geo.trackPts.length; i++) {
          const pt = geo.trackPts[i]; let fill = cellFill, icon = "", iconColor = "#64748b";
          if (isStartTile(N, i)) { const arm = Math.floor(i / 13); fill = COLOR_HEX[COLORS[arm]]; icon = "★"; iconColor = COLORS[arm] === "yellow" ? "#1e293b" : "#ffffff"; }
          else if (isStarTile(N, i)) { fill = starFill; icon = "★"; }
          html += '<g transform="translate(' + pt.x.toFixed(1) + ',' + pt.y.toFixed(1) + ') rotate(' + pt.deg.toFixed(1) + ')">';
          html += '<rect x="' + (-half).toFixed(1) + '" y="' + (-half).toFixed(1) + '" width="' + geo.cell + '" height="' + geo.cell + '" fill="' + fill + '" stroke="' + strokeCol + '" stroke-width="1.2"/>';
          if (icon) html += '<text x="0" y="' + (geo.cell * 0.16).toFixed(1) + '" text-anchor="middle" font-size="' + (geo.cell * 0.48).toFixed(1) + '" fill="' + iconColor + '" font-weight="800">' + icon + '</text>';
          html += '</g>';
        }
        for (let k = 0; k < N; k++) {
          const c = COLORS[k], hex = COLOR_HEX[c];
          for (const pt of geo.stretchPts[c]) html += '<rect x="' + (-half).toFixed(1) + '" y="' + (-half).toFixed(1) + '" width="' + geo.cell + '" height="' + geo.cell + '" transform="translate(' + pt.x.toFixed(1) + ',' + pt.y.toFixed(1) + ') rotate(' + pt.deg.toFixed(1) + ')" fill="' + hex + '" stroke="' + strokeCol + '" stroke-width="1.2"/>';
        }
        for (let k = 0; k < N; k++) {
          const c = COLORS[k], v1 = geo.polyVerts[k], v2 = geo.polyVerts[(k + 1) % N];
          html += '<polygon points="500,500 ' + v1.x.toFixed(1) + ',' + v1.y.toFixed(1) + ' ' + v2.x.toFixed(1) + ',' + v2.y.toFixed(1) + '" fill="' + COLOR_HEX[c] + '" stroke="#0f172a" stroke-width="1.6"/>';
          const done = getPlayerFinishedCount(st, c);
          if (st.activeColors.includes(c) && done > 0) {
            const mx = (500 + v1.x + v2.x) / 3, my = (500 + v1.y + v2.y) / 3;
            html += '<text x="' + mx.toFixed(1) + '" y="' + (my + 6).toFixed(1) + '" text-anchor="middle" font-size="22" font-weight="800" fill="' + (c === "yellow" ? "#1e293b" : "#ffffff") + '">' + done + '</text>';
          }
        }
        html += '<circle cx="500" cy="500" r="24" fill="#ffffff" stroke="#0f172a" stroke-width="2"/><text x="500" y="509" text-anchor="middle" font-size="24">👑</text>';

        const myTurn = canCurrentClientAct(currentGame), legalMoves = myTurn && st.phase === "move" ? getLegalMoves(st) : [];
        const movableSet = new Set(legalMoves.map((m) => m.color + ":" + m.tokenIndex));
        const posGroups = new Map();

        for (const c of st.activeColors) {
          for (let i = 0; i < 4; i++) {
            const prog = st.tokens[c][i]; if (prog === HOME_GOAL) continue;
            let key = "", pt = null;
            if (prog === -1) { pt = geo.yardSlots[c].slots[i]; key = "yard:" + c + ":" + i; }
            else if (prog < HOME_COL_BASE) { const tile = getGlobalTile(st, c, prog); pt = geo.trackPts[tile]; key = "track:" + tile; }
            else { const step = prog - HOME_COL_BASE; pt = geo.stretchPts[c][step]; key = "stretch:" + c + ":" + step; }
            if (!pt) continue;
            if (!posGroups.has(key)) posGroups.set(key, { pt, list: [] });
            posGroups.get(key).list.push({ color: c, index: i, movable: movableSet.has(c + ":" + i) });
          }
        }

        svg.innerHTML = html;
        const ns = "http://www.w3.org/2000/svg", tokenLayer = document.createElementNS(ns, "g");
        for (const group of posGroups.values()) {
          const { pt, list } = group, multi = list.length > 1, r = multi ? geo.cell * 0.23 : geo.cell * 0.35;
          const offsets = multi ? [[-r * 0.9, -r * 0.9], [r * 0.9, -r * 0.9], [-r * 0.9, r * 0.9], [r * 0.9, r * 0.9], [0, -r], [0, r]] : [[0, 0]];
          list.sort((a, b) => (a.movable ? 1 : 0) - (b.movable ? 1 : 0));
          list.forEach((tok, idx) => {
            const off = offsets[idx % offsets.length], tx = pt.x + off[0], ty = pt.y + off[1], g = document.createElementNS(ns, "g");
            if (tok.movable) {
              g.setAttribute("class", "svg-token-movable");
              const ring = document.createElementNS(ns, "circle");
              ring.setAttribute("cx", tx.toFixed(1)); ring.setAttribute("cy", ty.toFixed(1)); ring.setAttribute("r", (r + 5).toFixed(1));
              ring.setAttribute("fill", "none"); ring.setAttribute("stroke", "#ffffff"); ring.setAttribute("stroke-width", "3");
              g.appendChild(ring);
            }
            const circ = document.createElementNS(ns, "circle");
            circ.setAttribute("cx", tx.toFixed(1)); circ.setAttribute("cy", ty.toFixed(1)); circ.setAttribute("r", r.toFixed(1));
            circ.setAttribute("fill", COLOR_HEX[tok.color]); circ.setAttribute("stroke", "#ffffff"); circ.setAttribute("stroke-width", multi ? "2" : "3");
            g.appendChild(circ);
            const innerDot = document.createElementNS(ns, "circle");
            innerDot.setAttribute("cx", (tx - r * 0.22).toFixed(1)); innerDot.setAttribute("cy", (ty - r * 0.22).toFixed(1));
            innerDot.setAttribute("r", (r * 0.28).toFixed(1)); innerDot.setAttribute("fill", "rgba(255,255,255,0.4)");
            g.appendChild(innerDot);
            if (tok.movable) g.addEventListener("click", (e) => { e.stopPropagation(); sendWs({ type: "move_token", tokenIndex: tok.index }); });
            tokenLayer.appendChild(g);
          });
        }
        svg.appendChild(tokenLayer);
      }

      function canCurrentClientAct(g) {
        if (!g || g.status !== "playing") return false;
        return g.yourColors.includes(g.state.activeColors[g.state.turnIndex]);
      }

      function handleGameState(game) {
        const isNewRoom = !currentGame || currentGame.roomId !== game.roomId;
        const prevEvent = currentGame ? currentGame.lastEvent : null;
        currentGame = game;

        lobbyView.classList.add("hidden");
        gameView.classList.remove("hidden");

        if (isNewRoom) {
          document.getElementById("chat-log").innerHTML = "";
          gameOverModal.classList.add("hidden"); qrModal.classList.add("hidden");
          const url = new URL(location.href); url.searchParams.set("room", game.roomId); history.replaceState(null, "", url.toString());
        } else if (game.lastEvent && (!prevEvent || game.lastEvent.id !== prevEvent.id)) {
          const ev = game.lastEvent;
          if (ev.type === "roll") { playSound("dice"); animateDiceTo(ev.dice); }
          else if (ev.type === "move") {
            if (ev.won) playSound("win");
            else if (ev.captured) playSound("capture");
            else if (ev.reachedHome) playSound("home");
            else playSound("move");
          }
        }

        if (game.status === "finished") showGameOverModal(game);
        else gameOverModal.classList.add("hidden");

        if (game.status === "playing" && canCurrentClientAct(game) && game.mode === "lan") {
          document.title = "🎲 YOUR TURN! — " + BASE_TITLE;
        } else {
          document.title = BASE_TITLE;
        }

        renderLudoBoard();
        renderPlayersAndSidebar();
        handleAutoMoveIfSingle();
        startTurnCountdown();
      }

      function animateDiceTo(finalVal) {
        clearInterval(diceRollAnimTimer);
        const cube = document.getElementById("dice-cube"); cube.classList.add("rolling");
        let ticks = 0;
        diceRollAnimTimer = setInterval(() => {
          drawDiceFace(1 + Math.floor(Math.random() * 6)); ticks++;
          if (ticks >= 5) { clearInterval(diceRollAnimTimer); cube.classList.remove("rolling"); drawDiceFace(finalVal || 1); }
        }, 55);
      }

      function handleAutoMoveIfSingle() {
        clearTimeout(autoMoveTimer);
        const g = currentGame;
        if (!settings.autoMove || !g || g.state.phase !== "move" || !canCurrentClientAct(g)) return;
        const legal = getLegalMoves(g.state);
        if (legal.length === 1) autoMoveTimer = setTimeout(() => sendWs({ type: "move_token", tokenIndex: legal[0].tokenIndex }), 320);
      }

      function startTurnCountdown() {
        clearInterval(turnTimerInterval);
        const pill = document.getElementById("turn-timer-pill"), g = currentGame;
        if (!g || g.status !== "playing" || !g.turnTimeoutSec || g.turnRemainingMs === null) { pill.classList.add("hidden"); return; }
        const localDeadline = Date.now() + g.turnRemainingMs;
        pill.classList.remove("hidden");
        const update = () => { pill.textContent = Math.max(0, Math.ceil((localDeadline - Date.now()) / 1000)) + "s"; };
        update(); turnTimerInterval = setInterval(update, 250);
      }

      function renderLudoBoard() {
        const g = currentGame, st = g.state, classicGrid = document.getElementById("ludo-grid"), radialSvg = document.getElementById("ludo-radial-svg");
        if (st.boardArms <= 4) {
          classicGrid.classList.remove("hidden"); radialSvg.classList.add("hidden");
          const legalMoves = canCurrentClientAct(g) && st.phase === "move" ? getLegalMoves(st) : [];
          renderClassic4Tokens(st, new Set(legalMoves.map((m) => m.color + ":" + m.tokenIndex)));
        } else {
          classicGrid.classList.add("hidden"); radialSvg.classList.remove("hidden");
          renderRadialBoard();
        }
      }

      function renderPlayersAndSidebar() {
        const g = currentGame, st = g.state, turnColor = st.activeColors[st.turnIndex], need = st.variant === "quick" ? 2 : 4;
        const pg = document.getElementById("players-grid");
        pg.innerHTML = st.activeColors.map((c) => {
          const p = g.players[c], isTurn = g.status === "playing" && turnColor === c, done = getPlayerFinishedCount(st, c);
          const team = getTeamOf(st, c), teamLbl = team ? (" [T" + team + "]") : "";
          const botLbl = p.isAI ? " 🤖" : !p.connected && g.mode === "lan" ? " (off)" : "";
          const killLbl = st.variant === "master" ? " ⚔" + st.kills[c] : "";
          return '<div class="p-card ' + c + (isTurn ? " active" : "") + '"><div style="display:flex;align-items:center;gap:6px;min-width:0;"><span class="p-swatch ' + c + '"></span><span style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(p.name) + botLbl + teamLbl + '</span></div><span style="font-size:0.76rem;color:var(--muted);flex-shrink:0;">🏠' + done + '/' + need + killLbl + '</span></div>';
        }).join("");

        drawDiceFace(st.dice || 1);
        const rollBtn = document.getElementById("roll-btn"), rerollBtn = document.getElementById("reroll-btn"), passBtn = document.getElementById("pass-btn");
        const canAct = canCurrentClientAct(g), activeP = g.players[turnColor], controlled = getControlledColor(st, turnColor);
        const legalMoves = st.phase === "move" ? getLegalMoves(st) : [];

        rerollBtn.classList.toggle("hidden", !(canAct && st.phase === "move" && st.canRerollThisTurn && (st.rerollsLeft[turnColor] || 0) > 0));
        passBtn.classList.toggle("hidden", !(canAct && st.phase === "move" && legalMoves.length === 0));

        if (g.status === "waiting") {
          document.getElementById("turn-banner").textContent = "Waiting for players...";
          document.getElementById("turn-sub").textContent = g.filledCount + "/" + g.maxPlayers + " joined";
          rollBtn.disabled = true;
        } else if (g.status === "finished") {
          document.getElementById("turn-banner").textContent = "Game Over!";
          document.getElementById("turn-sub").textContent = (COLOR_NAMES[st.winner] || st.winner) + " won!";
          rollBtn.disabled = true;
        } else {
          const prefix = activeP ? activeP.name : COLOR_NAMES[turnColor];
          document.getElementById("turn-banner").textContent = prefix + "'s Turn (" + COLOR_NAMES[turnColor] + ")";
          if (st.phase === "roll") {
            document.getElementById("turn-sub").textContent = canAct ? "Your turn — roll the dice!" : "Waiting for roll...";
            rollBtn.disabled = !canAct;
          } else if (legalMoves.length === 0) {
            document.getElementById("turn-sub").textContent = canAct ? "No moves — Re-Roll or Pass Turn" : "Deciding...";
            rollBtn.disabled = true;
          } else {
            const helperTxt = controlled && controlled !== turnColor ? " (move teammate " + COLOR_NAMES[controlled] + ")" : "";
            document.getElementById("turn-sub").textContent = canAct ? ("Rolled " + st.dice + "! Click a glowing token" + helperTxt) : ("Rolled " + st.dice + " — choosing move...");
            rollBtn.disabled = true;
          }
        }

        const modeTag = g.mode === "lan" ? (tunnelState.status === "active" ? "ONLINE" : "LAN") : g.mode === "local" ? "LOCAL" : "AI";
        document.getElementById("room-badge").textContent = modeTag + " • " + g.roomId;
        const teamLabel = st.teamMode ? (" " + (st.activeColors.length / 2) + "v" + (st.activeColors.length / 2)) : (" " + st.activeColors.length + "P");
        document.getElementById("room-mode-title").textContent = st.variant.toUpperCase() + teamLabel;

        const showShare = g.mode === "lan" && g.status === "waiting";
        document.getElementById("share-banner").classList.toggle("hidden", !showShare);
        document.getElementById("share-code").textContent = g.roomId;
        const pinBox = document.getElementById("share-pin-box");
        if (showShare && g.hostPin) { pinBox.classList.remove("hidden"); document.getElementById("share-pin-digits").textContent = g.hostPin; } else pinBox.classList.add("hidden");
        document.getElementById("fill-bots-btn").classList.toggle("hidden", !(showShare && g.isHost));
        if (showShare) updateShareQr();

        const anyOfflineHuman = g.mode === "lan" && g.yourColors.length === 0 && st.activeColors.some((c) => !g.players[c].isAI && !g.players[c].connected);
        document.getElementById("reclaim-banner").classList.toggle("hidden", !anyOfflineHuman);

        document.getElementById("room-qr-btn").classList.toggle("hidden", g.mode !== "lan");
        document.getElementById("room-qr-btn").textContent = g.hostPin ? "📱 Share / PIN" : "📱 Share / QR";
        document.getElementById("undo-btn").classList.toggle("hidden", !(g.mode !== "lan" && g.status === "playing"));
        document.getElementById("undo-btn").disabled = !g.canUndo;

        const rematchBtn = document.getElementById("rematch-btn"), canRematch = g.status === "finished" && g.yourColors.length > 0;
        rematchBtn.classList.toggle("hidden", !canRematch);
        const voted = g.yourColors.some((c) => g.rematchVotes.includes(c));
        rematchBtn.textContent = voted ? "✓ Rematch Requested" : "↻ Rematch";
        rematchBtn.disabled = voted;

        document.getElementById("chat-box").classList.toggle("hidden", g.mode !== "lan");

        const logsEl = document.getElementById("logs-scroll");
        logsEl.innerHTML = st.logs.map((l) => "<div>• " + escapeHtml(l) + "</div>").join("") || '<div class="room-meta">Match started!</div>';
        logsEl.scrollTop = logsEl.scrollHeight;
      }

      function showGameOverModal(g) {
        const st = g.state, standings = getStandings(st);
        document.getElementById("gameover-title").textContent = "🏆 " + (COLOR_NAMES[st.winner] || st.winner) + " Wins!";
        const medals = ["🥇", "🥈", "🥉", "4.", "5.", "6.", "7.", "8."];
        document.getElementById("gameover-standings").innerHTML = standings.map((row, idx) => {
          const pName = g.players[row.color]?.name || row.name;
          return '<div class="room-item"><span>' + medals[idx] + ' <strong style="color:var(--' + row.color + ');">' + escapeHtml(pName) + '</strong></span><span class="room-meta">🏠 ' + row.finished + ' • ⚔ ' + row.kills + ' • 🎲 ' + row.rolls + ' (' + row.sixes + '×6)</span></div>';
        }).join("");
        document.getElementById("gameover-rematch-btn").classList.toggle("hidden", g.yourColors.length === 0);
        gameOverModal.classList.remove("hidden");
      }

      function parsePlayerSelection(val) {
        if (val === "teams4") return { playerCount: 4, teamMode: true };
        if (val === "teams6") return { playerCount: 6, teamMode: true };
        if (val === "teams8") return { playerCount: 8, teamMode: true };
        return { playerCount: Number(val) || 4, teamMode: false };
      }

      document.getElementById("start-ai-btn").addEventListener("click", () => {
        const sel = parsePlayerSelection(document.getElementById("ai-players").value);
        sendWs({
          type: "create_game", mode: "ai", playerCount: sel.playerCount, teamMode: sel.teamMode,
          colorPref: document.getElementById("ai-color").value, difficulty: document.getElementById("ai-diff").value,
          variant: document.getElementById("ai-variant").value, safeStars: document.getElementById("ai-stars").checked,
          safePairs: document.getElementById("ai-pairs").checked, captureBonus: document.getElementById("ai-capbonus").checked,
          luckyReroll: document.getElementById("ai-reroll").checked, deployOnOne: document.getElementById("ai-one").checked,
          fullPodium: document.getElementById("ai-podium").checked, name: nameInput.value.trim() || "Player",
        });
      });

      document.getElementById("host-lan-btn").addEventListener("click", () => {
        const sel = parsePlayerSelection(document.getElementById("lan-players").value);
        sendWs({
          type: "create_game", mode: "lan", playerCount: sel.playerCount, teamMode: sel.teamMode,
          colorPref: document.getElementById("lan-color").value, variant: document.getElementById("lan-variant").value,
          turnTimeoutSec: Number(document.getElementById("lan-timer").value) || 0,
          safeStars: document.getElementById("lan-stars").checked, safePairs: document.getElementById("lan-pairs").checked,
          luckyReroll: document.getElementById("lan-reroll").checked, fullPodium: document.getElementById("lan-podium").checked,
          captureBonus: true, isPrivate: document.getElementById("lan-private").checked, name: nameInput.value.trim() || "Player",
        });
      });

      document.getElementById("start-local-btn").addEventListener("click", () => {
        const seats = {}; let activeCount = 0;
        for (const c of COLORS) {
          const type = document.getElementById("pp-type-" + c).value;
          const name = document.getElementById("pp-name-" + c).value.trim() || COLOR_NAMES[c];
          seats[c] = { type, name }; if (type !== "off") activeCount++;
        }
        const teamMode = document.getElementById("local-teams").checked;
        if (teamMode && (activeCount < 4 || activeCount % 2 !== 0)) return showToast("Team Battle requires 4, 6, or 8 active players!");
        if (activeCount < 2) return showToast("Enable at least 2 players to start Pass & Play.");
        sendWs({
          type: "create_game", mode: "local", teamMode, variant: document.getElementById("local-variant").value,
          fullPodium: document.getElementById("local-podium").checked, safeStars: true, captureBonus: true, localSeats: seats,
        });
      });

      function joinByCodeInput() {
        const code = document.getElementById("join-code-input").value.trim().toUpperCase();
        if (!code) return showToast("Enter a 4-character room code.");
        sendWs({ type: "join_room", roomId: code, name: nameInput.value.trim() || "Player" });
      }
      document.getElementById("join-code-btn").addEventListener("click", joinByCodeInput);
      document.getElementById("join-code-input").addEventListener("keydown", (e) => { if (e.key === "Enter") joinByCodeInput(); });

      function triggerRoll() {
        if (!currentGame || !canCurrentClientAct(currentGame) || currentGame.state.phase !== "roll") return;
        sendWs({ type: "roll_dice" });
      }
      document.getElementById("roll-btn").addEventListener("click", triggerRoll);
      document.getElementById("dice-cube").addEventListener("click", triggerRoll);
      document.getElementById("reroll-btn").addEventListener("click", () => sendWs({ type: "reroll_dice" }));
      document.getElementById("pass-btn").addEventListener("click", () => sendWs({ type: "pass_turn" }));

      document.getElementById("undo-btn").addEventListener("click", () => sendWs({ type: "undo" }));
      document.getElementById("fill-bots-btn").addEventListener("click", () => sendWs({ type: "fill_bots_and_start" }));
      document.getElementById("claim-seat-btn").addEventListener("click", () => sendWs({ type: "claim_seat", name: nameInput.value.trim() || "Player" }));
      document.getElementById("rematch-btn").addEventListener("click", () => sendWs({ type: "request_rematch" }));
      document.getElementById("gameover-rematch-btn").addEventListener("click", () => sendWs({ type: "request_rematch" }));

      function returnToLobby() {
        clearInterval(turnTimerInterval); clearTimeout(autoMoveTimer); currentGame = null; document.title = BASE_TITLE;
        gameOverModal.classList.add("hidden"); qrModal.classList.add("hidden");
        sendWs({ type: "leave_room" }); gameView.classList.add("hidden"); lobbyView.classList.remove("hidden");
        const url = new URL(location.href); url.searchParams.delete("room"); history.replaceState(null, "", url.toString());
        updateLobbyQr();
      }
      document.getElementById("leave-btn").addEventListener("click", returnToLobby);
      document.getElementById("gameover-lobby-btn").addEventListener("click", returnToLobby);

      document.getElementById("lobby-qr-btn").addEventListener("click", () => openQrModalFor(currentGame ? currentGame.roomId : null));
      document.getElementById("room-qr-btn").addEventListener("click", () => openQrModalFor(currentGame ? currentGame.roomId : null));
      document.getElementById("qr-modal-copy-btn").addEventListener("click", () => { const u = getJoinUrl(currentGame ? currentGame.roomId : null); copyText(u); showToast("Copied: " + u); });
      document.getElementById("close-qr-modal-btn").addEventListener("click", () => qrModal.classList.add("hidden"));
      document.getElementById("copy-link-btn").addEventListener("click", () => { const l = getJoinUrl(currentGame.roomId); copyText(l); showToast("Copied: " + l); });

      function appendChat(msg) {
        const div = document.createElement("div"); div.innerHTML = "<strong>" + escapeHtml(msg.sender) + ":</strong> " + escapeHtml(msg.text);
        const log = document.getElementById("chat-log"); log.appendChild(div); log.scrollTop = log.scrollHeight;
      }
      document.getElementById("chat-form").addEventListener("submit", (e) => { e.preventDefault(); const i = document.getElementById("chat-input"); const t = i.value.trim(); if (!t) return; sendWs({ type: "chat", text: t }); i.value = ""; });
      document.querySelectorAll(".emoji-btn").forEach((btn) => btn.addEventListener("click", () => sendWs({ type: "chat", text: btn.dataset.emoji })));

      document.getElementById("settings-btn").addEventListener("click", () => document.getElementById("settings-modal").classList.remove("hidden"));
      document.getElementById("close-settings-btn").addEventListener("click", () => document.getElementById("settings-modal").classList.add("hidden"));
      document.getElementById("help-btn").addEventListener("click", () => document.getElementById("help-modal").classList.remove("hidden"));
      document.getElementById("close-help-btn").addEventListener("click", () => document.getElementById("help-modal").classList.add("hidden"));

      document.getElementById("opt-theme").addEventListener("change", (e) => { settings.theme = e.target.value; applySettings(); });
      document.getElementById("opt-sound").addEventListener("change", (e) => { settings.sound = e.target.checked; applySettings(); });
      document.getElementById("opt-automove").addEventListener("change", (e) => { settings.autoMove = e.target.checked; applySettings(); });

      window.addEventListener("keydown", (e) => {
        if (!currentGame) return;
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.code === "Space") { e.preventDefault(); triggerRoll(); }
      });

      buildClassic4BoardDom();
      applySettings();
      updateTunnelUi();
      updateLobbyQr();
      connectWs();
    })();
  </script>
</body>
</html>`;

// ============================================================================
// 3. BUN-NATIVE ONLINE PIPELINE (STUN + UPnP + bunx + Cloudflare + SSH + WS Deflate)
// ============================================================================
const args = process.argv.slice(2);
let explicitPort = false;
let preferredPort = parseInt(process.env.PORT || "3001", 10);
const shouldOpen = !args.includes("--no-open");
const lanOnly = args.includes("--lan-only");
let customPublicUrl = process.env.PUBLIC_URL || null;
let tunnelToken = process.env.CLOUDFLARE_TUNNEL_TOKEN || null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port" && args[i + 1]) { preferredPort = parseInt(args[i + 1], 10) || 3001; explicitPort = true; }
  else if (args[i].startsWith("--port=")) { preferredPort = parseInt(args[i].split("=")[1], 10) || 3001; explicitPort = true; }
  else if (args[i] === "--public-url" && args[i + 1]) { customPublicUrl = args[i + 1].replace(/\/+$/, ""); }
  else if (args[i].startsWith("--public-url=")) { customPublicUrl = args[i].split("=")[1].replace(/\/+$/, ""); }
  else if (args[i] === "--tunnel-token" && args[i + 1]) { tunnelToken = args[i + 1].trim(); }
  else if (args[i].startsWith("--tunnel-token=")) { tunnelToken = args[i].split("=")[1].trim(); }
}

function getLanIPv4Addresses() {
  const nets = os.networkInterfaces(), ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === "IPv4" || net.family === 4;
      if (isV4 && !net.internal && !net.address.startsWith("169.254.")) {
        let priority = 10;
        if (/vethernet|wsl|docker|vbox|vmware|vmnet|tailscale|zerotier|tun|tap/i.test(name)) priority += 100;
        if (/wi-?fi|wlan|en0|en1|eth|ethernet/i.test(name)) priority -= 10;
        if (net.address.startsWith("192.168.")) priority += 0;
        else if (net.address.startsWith("10.")) priority += 2;
        else priority += 5;
        ips.push({ iface: name, address: net.address, priority });
      }
    }
  }
  ips.sort((a, b) => a.priority - b.priority);
  return ips;
}

function openBrowserCrossPlatform(url) {
  try {
    if (process.platform === "win32") Bun.spawn(["cmd", "/c", "start", "", url], { stdout: "ignore", stderr: "ignore" });
    else if (process.platform === "darwin") Bun.spawn(["open", url], { stdout: "ignore", stderr: "ignore" });
    else Bun.spawn(["xdg-open", url], { stdout: "ignore", stderr: "ignore" });
  } catch {}
}

let tunnelProc = null, tunnelRunToken = 0, userDisabledTunnel = lanOnly;
let tunnelStatus = customPublicUrl
  ? { status: "active", url: customPublicUrl, provider: "Custom", note: null, message: null, error: null }
  : { status: "idle", url: null, provider: null, note: null, message: null, error: null };

function broadcastTunnelStatus() {
  const payload = JSON.stringify({ type: "tunnel_status", tunnel: tunnelStatus });
  for (const ws of clients.keys()) if (ws.readyState === 1) ws.send(payload);
}
function setTunnelStarting(message) {
  tunnelStatus = { status: "starting", url: null, provider: null, note: null, message, error: null };
  broadcastTunnelStatus();
}
function stopPublicTunnel() {
  userDisabledTunnel = true; tunnelRunToken++;
  if (tunnelProc) { try { tunnelProc.kill(); } catch {} tunnelProc = null; }
  tunnelStatus = customPublicUrl
    ? { status: "active", url: customPublicUrl, provider: "Custom", note: null, message: null, error: null }
    : { status: "idle", url: null, provider: null, note: null, message: null, error: null };
  broadcastTunnelStatus();
}
function stripAnsi(s) { return s.replace(new RegExp(String.fromCharCode(27) + "\\[[0-9;]*[A-Za-z]", "g"), ""); }
function readStreamChunks(stream, onText) {
  if (!stream) return;
  const reader = stream.getReader(), decoder = new TextDecoder();
  (async () => { try { while (true) { const { value, done } = await reader.read(); if (done) break; if (value) onText(decoder.decode(value, { stream: true })); } } catch {} })();
}
function safeUnlink(p) { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} }

async function discoverPublicIpViaBunStun() {
  const servers = [
    { host: "stun.cloudflare.com", port: 3478 },
    { host: "stun.l.google.com", port: 19302 },
  ];
  for (const srv of servers) {
    try {
      const addrs = await dns.resolve4(srv.host);
      if (!addrs || !addrs.length) continue;
      const targetIp = addrs[0];
      const txId = crypto.randomBytes(12);
      const req = Buffer.alloc(20);
      req.writeUInt16BE(0x0001, 0); req.writeUInt16BE(0x0000, 2); req.writeUInt32BE(0x2112a442, 4);
      txId.copy(req, 8);

      const ip = await new Promise(async (resolve) => {
        let sock = null, done = false;
        const timer = setTimeout(() => { if (!done) { done = true; try { sock?.close(); } catch {} resolve(null); } }, 1800);
        try {
          sock = await Bun.udpSocket({
            socket: {
              data(_s, buf) {
                if (done || buf.length < 20 || buf.readUInt16BE(0) !== 0x0101) return;
                let off = 20;
                while (off + 4 <= buf.length) {
                  const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 2);
                  if (off + 4 + len > buf.length) break;
                  if (type === 0x0020 && len >= 8 && buf[off + 5] === 0x01) {
                    const rawIp = (buf.readUInt32BE(off + 8) ^ 0x2112a442) >>> 0;
                    const out = [(rawIp >>> 24) & 255, (rawIp >>> 16) & 255, (rawIp >>> 8) & 255, rawIp & 255].join(".");
                    done = true; clearTimeout(timer); try { sock.close(); } catch {} resolve(out); return;
                  }
                  if (type === 0x0001 && len >= 8 && buf[off + 5] === 0x01) {
                    const rawIp = buf.readUInt32BE(off + 8) >>> 0;
                    const out = [(rawIp >>> 24) & 255, (rawIp >>> 16) & 255, (rawIp >>> 8) & 255, rawIp & 255].join(".");
                    done = true; clearTimeout(timer); try { sock.close(); } catch {} resolve(out); return;
                  }
                  off += 4 + Math.ceil(len / 4) * 4;
                }
              },
            },
          });
          sock.send(req, srv.port, targetIp);
        } catch {
          if (!done) { done = true; clearTimeout(timer); resolve(null); }
        }
      });
      if (ip) return ip;
    } catch {}
  }
  try {
    const r = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(2000) });
    if (r.ok) return (await r.text()).trim();
  } catch {}
  return null;
}

async function tryBunUpnpPortMap(localPort, lanIp) {
  if (!lanIp) return false;
  try {
    const locationUrl = await new Promise(async (resolve) => {
      let sock = null, done = false;
      const timer = setTimeout(() => { if (!done) { done = true; try { sock?.close(); } catch {} resolve(null); } }, 1400);
      try {
        sock = await Bun.udpSocket({
          socket: {
            data(_s, buf) {
              if (done) return;
              const m = buf.toString("utf8").match(/LOCATION:\s*(http:\/\/[^\r\n]+)/i);
              if (m) { done = true; clearTimeout(timer); try { sock.close(); } catch {} resolve(m[1].trim()); }
            },
          },
        });
        const msg =
          "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n" +
          'MAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n';
        sock.send(msg, 1900, "239.255.255.250");
      } catch {
        if (!done) { done = true; clearTimeout(timer); resolve(null); }
      }
    });
    if (!locationUrl) return false;
    const xmlRes = await fetch(locationUrl, { signal: AbortSignal.timeout(1500) });
    if (!xmlRes.ok) return false;
    const xml = await xmlRes.text();
    const svcMatch = xml.match(/<serviceType>(urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:\d+)<\/serviceType>[\s\S]*?<controlURL>([^<]+)<\/controlURL>/i);
    if (!svcMatch) return false;

    const serviceType = svcMatch[1], controlUrl = new URL(svcMatch[2].trim(), locationUrl).toString();
    const soap =
      '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      '<s:Body><u:AddPortMapping xmlns:u="' + serviceType + '"><NewRemoteHost></NewRemoteHost>' +
      '<NewExternalPort>' + localPort + '</NewExternalPort><NewProtocol>TCP</NewProtocol>' +
      '<NewInternalPort>' + localPort + '</NewInternalPort><NewInternalClient>' + lanIp + '</NewInternalClient>' +
      '<NewEnabled>1</NewEnabled><NewPortMappingDescription>BunLudo</NewPortMappingDescription>' +
      '<NewLeaseDuration>3600</NewLeaseDuration></u:AddPortMapping></s:Body></s:Envelope>';

    const soapRes = await fetch(controlUrl, {
      method: "POST",
      headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPAction: `"${serviceType}#AddPortMapping"` },
      body: soap,
      signal: AbortSignal.timeout(1800),
    });
    return soapRes.ok;
  } catch { return false; }
}

function getCloudflaredAssetInfo() {
  const p = process.platform, a = os.arch();
  if (p === "win32") {
    const file = a === "ia32" ? "cloudflared-windows-386.exe" : "cloudflared-windows-amd64.exe";
    return { url: `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`, binName: "cloudflared.exe", tmpName: "cloudflared.tmp.exe", isTgz: false };
  }
  if (p === "darwin") {
    const file = a === "arm64" ? "cloudflared-darwin-arm64.tgz" : "cloudflared-darwin-amd64.tgz";
    return { url: `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`, binName: "cloudflared", tmpName: "cloudflared.tmp", isTgz: true };
  }
  let file = "cloudflared-linux-amd64";
  if (a === "arm64") file = "cloudflared-linux-arm64";
  else if (a === "arm") file = "cloudflared-linux-arm";
  else if (a === "ia32") file = "cloudflared-linux-386";
  return { url: `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`, binName: "cloudflared", tmpName: "cloudflared.tmp", isTgz: false };
}

async function verifyCloudflaredBinary(binPath) {
  try {
    if (!binPath || !fs.existsSync(binPath) || fs.statSync(binPath).size < 5 * 1024 * 1024) return false;
    const proc = Bun.spawn([binPath, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let out = "";
    readStreamChunks(proc.stdout, (t) => { out += t; });
    readStreamChunks(proc.stderr, (t) => { out += t; });
    const exited = await Promise.race([proc.exited, new Promise((res) => setTimeout(() => { try { proc.kill(); } catch {} res(-1); }, 4000))]);
    return exited === 0 && /cloudflared version/i.test(out);
  } catch { return false; }
}

async function downloadFreshCloudflared(token) {
  const binDir = path.join(os.homedir(), ".bun-ludo", "bin");
  const info = getCloudflaredAssetInfo(), binPath = path.join(binDir, info.binName), tmpPath = path.join(binDir, info.tmpName);
  fs.mkdirSync(binDir, { recursive: true }); safeUnlink(binPath); safeUnlink(tmpPath);
  setTunnelStarting("Downloading fresh cloudflared binary...");
  const resp = await fetch(info.url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
  if (token !== tunnelRunToken) throw new Error("Cancelled");
  if (info.isTgz) {
    const tgzPath = path.join(binDir, "cloudflared.tgz");
    await Bun.write(tgzPath, resp);
    const code = await Bun.spawn(["tar", "-xzf", tgzPath, "-C", binDir], { stdout: "ignore", stderr: "pipe" }).exited;
    safeUnlink(tgzPath);
    if (code !== 0 || !fs.existsSync(binPath)) throw new Error("Extract failed");
    fs.chmodSync(binPath, 0o755);
  } else {
    await Bun.write(tmpPath, resp);
    if (process.platform !== "win32") fs.chmodSync(tmpPath, 0o755);
    if (!(await verifyCloudflaredBinary(tmpPath))) { safeUnlink(tmpPath); throw new Error("Integrity check failed"); }
    fs.renameSync(tmpPath, binPath);
  }
  if (!(await verifyCloudflaredBinary(binPath))) { safeUnlink(binPath); throw new Error("Health check failed"); }
  return binPath;
}

async function ensureHealthyCloudflared(token, forceReinstall = false) {
  const binDir = path.join(os.homedir(), ".bun-ludo", "bin"), info = getCloudflaredAssetInfo();
  const managedPath = path.join(binDir, info.binName);
  if (forceReinstall) { safeUnlink(managedPath); return await downloadFreshCloudflared(token); }
  if (fs.existsSync(managedPath)) {
    if (await verifyCloudflaredBinary(managedPath)) return managedPath;
    safeUnlink(managedPath); return await downloadFreshCloudflared(token);
  }
  const sysPath = Bun.which("cloudflared");
  if (sysPath && (await verifyCloudflaredBinary(sysPath))) return sysPath;
  return await downloadFreshCloudflared(token);
}

async function verifyPublicUrlReachable(url, token) {
  for (let i = 0; i < 4; i++) {
    if (token !== tunnelRunToken) return false;
    try {
      const r = await fetch(url + "/api/info", { headers: { "User-Agent": "BunLudoHealth/1.0" }, signal: AbortSignal.timeout(2200) });
      if (r.ok) { const j = await r.json(); if (j && typeof j.port === "number") return true; }
    } catch {}
    await new Promise((res) => setTimeout(res, 800));
  }
  return false;
}

function spawnTunnelAttempt({ label, cmd, urlRegex, localPort, token, timeoutMs = 8500 }) {
  return new Promise((resolve) => {
    setTunnelStarting(`Trying ${label}...`);
    let proc;
    try { proc = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }); }
    catch { return resolve({ proc: null, url: null, crashed: true, err: `Cannot start ${label}` }); }

    let settled = false, lastErr = "";
    const startedAt = Date.now();
    const timer = setTimeout(() => { if (!settled) { settled = true; try { proc.kill(); } catch {} resolve({ proc: null, url: null, crashed: false, err: lastErr || `${label} timed out` }); } }, timeoutMs);

    const onChunk = (raw) => {
      if (settled || token !== tunnelRunToken) return;
      const clean = stripAnsi(raw), m = clean.match(urlRegex);
      if (m) { settled = true; clearTimeout(timer); resolve({ proc, url: m[0], crashed: false, err: null }); return; }
      if (/ERR|failed|error|denied|refused/i.test(clean)) lastErr = clean.trim().split(/\r?\n/).pop().slice(0, 100);
    };
    readStreamChunks(proc.stdout, onChunk);
    readStreamChunks(proc.stderr, onChunk);

    proc.exited.then((code) => {
      if (!settled) { settled = true; clearTimeout(timer); resolve({ proc: null, url: null, crashed: (Date.now() - startedAt) < 2500 && code !== 0, err: lastErr || `${label} exited (${code})` }); }
      else if (tunnelProc === proc && tunnelStatus.status === "active" && !userDisabledTunnel) {
        tunnelProc = null;
        tunnelStatus = { status: "starting", url: null, provider: null, note: null, message: "Connection dropped — auto-healing...", error: null };
        broadcastTunnelStatus();
        setTimeout(() => { if (!userDisabledTunnel) startPublicTunnel(localPort, true); }, 1000);
      }
    });
  });
}

async function tryCandidate(label, cmd, urlRegex, localPort, token, timeoutMs, note = null) {
  if (token !== tunnelRunToken) return null;
  const att = await spawnTunnelAttempt({ label, cmd, urlRegex, localPort, token, timeoutMs });
  if (token !== tunnelRunToken) { if (att.proc) try { att.proc.kill(); } catch {} return null; }
  if (!att.url || !att.proc) return { ok: false, crashed: att.crashed, err: att.err };

  setTunnelStarting(`Verifying ${label} reachability...`);
  const ok = await verifyPublicUrlReachable(att.url, token);
  if (token !== tunnelRunToken) { try { att.proc.kill(); } catch {} return null; }
  if (!ok) { try { att.proc.kill(); } catch {} return { ok: false, crashed: false, err: `${label} unreachable` }; }
  return { ok: true, proc: att.proc, url: att.url, provider: label, note };
}

async function startPublicTunnel(localPort, forceRepair = false) {
  userDisabledTunnel = false;
  if (customPublicUrl && !tunnelToken) {
    tunnelStatus = { status: "active", url: customPublicUrl, provider: "Custom", note: null, message: null, error: null };
    broadcastTunnelStatus(); return;
  }
  if (!forceRepair && (tunnelStatus.status === "active" || tunnelStatus.status === "starting")) return;
  if (tunnelProc) { try { tunnelProc.kill(); } catch {} tunnelProc = null; }

  const myToken = ++tunnelRunToken;
  setTunnelStarting("Discovering public IP via Bun STUN & testing UPnP...");

  const lanList = getLanIPv4Addresses();
  const primaryLanIp = lanList[0]?.address || null;
  const [publicIp, upnpMapped] = await Promise.all([
    discoverPublicIpViaBunStun(),
    tryBunUpnpPortMap(localPort, primaryLanIp),
  ]);
  if (myToken !== tunnelRunToken) return;

  if (publicIp) {
    const directUrl = `http://${publicIp}:${localPort}`;
    if (upnpMapped || !forceRepair) {
      setTunnelStarting(`Testing direct connection (${directUrl})...`);
      const directOk = await verifyPublicUrlReachable(directUrl, myToken);
      if (myToken !== tunnelRunToken) return;
      if (directOk) {
        tunnelStatus = { status: "active", url: directUrl, provider: upnpMapped ? "Bun Direct (UPnP)" : "Bun Direct", note: "Direct P2P host connection (lowest latency, zero middleman!)", message: null, error: null };
        console.log(`  🌍 Online (${tunnelStatus.provider}): ${directUrl}`);
        broadcastTunnelStatus();
        return;
      }
    }
  }

  let lastError = "";

  let cfBin = null;
  try { cfBin = await ensureHealthyCloudflared(myToken, forceRepair); }
  catch (err) { lastError = err?.message || "cloudflared unavailable"; }
  if (myToken !== tunnelRunToken) return;

  if (cfBin && tunnelToken) {
    try {
      const proc = Bun.spawn([cfBin, "tunnel", "--no-autoupdate", "run", "--token", tunnelToken], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      tunnelProc = proc;
      if (customPublicUrl && await verifyPublicUrlReachable(customPublicUrl, myToken)) {
        tunnelStatus = { status: "active", url: customPublicUrl, provider: "Cloudflare Permanent", note: null, message: null, error: null };
        console.log(`  🌍 Online (Permanent): ${customPublicUrl}`);
        broadcastTunnelStatus(); return;
      }
    } catch {}
  }

  if (cfBin && !tunnelToken) {
    const cfStrategies = [
      { label: "Cloudflare HTTP/2", args: [cfBin, "tunnel", "--no-autoupdate", "--edge-ip-version", "4", "--protocol", "http2", "--url", `http://127.0.0.1:${localPort}`] },
      { label: "Cloudflare QUIC", args: [cfBin, "tunnel", "--no-autoupdate", "--edge-ip-version", "4", "--protocol", "quic", "--url", `http://127.0.0.1:${localPort}`] },
    ];
    let quickCrashed = false;
    for (const s of cfStrategies) {
      const res = await tryCandidate(s.label, s.args, /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/, localPort, myToken, 8000);
      if (!res || myToken !== tunnelRunToken) return;
      if (res.ok) { tunnelProc = res.proc; tunnelStatus = { status: "active", url: res.url, provider: s.label, note: null, message: null, error: null }; console.log(`  🌍 Online (${s.label}): ${res.url}`); broadcastTunnelStatus(); return; }
      if (res.crashed) quickCrashed = true;
      lastError = res.err || lastError;
    }
    if (quickCrashed && !forceRepair) {
      try {
        cfBin = await ensureHealthyCloudflared(myToken, true);
        const retry = await tryCandidate("Cloudflare (Repaired)", [cfBin, "tunnel", "--no-autoupdate", "--edge-ip-version", "4", "--protocol", "http2", "--url", `http://127.0.0.1:${localPort}`], /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/, localPort, myToken, 8000);
        if (retry && retry.ok && myToken === tunnelRunToken) { tunnelProc = retry.proc; tunnelStatus = { status: "active", url: retry.url, provider: retry.provider, note: null, message: null, error: null }; console.log(`  🌍 Online (${retry.provider}): ${retry.url}`); broadcastTunnelStatus(); return; }
      } catch (e) { lastError = e?.message || lastError; }
    }
  }

  const bunBin = process.execPath || Bun.which("bun");
  const bunxBin = Bun.which("bunx");
  const ltCmd = bunxBin ? [bunxBin, "--yes", "localtunnel", "--port", String(localPort)] : bunBin ? [bunBin, "x", "--yes", "localtunnel", "--port", String(localPort)] : null;
  if (ltCmd && myToken === tunnelRunToken) {
    const ltNote = publicIp ? `If visitor is asked for Tunnel Password, enter: ${publicIp}` : null;
    const ltRes = await tryCandidate("BunX Localtunnel", ltCmd, /https:\/\/[a-zA-Z0-9-]+\.loca\.lt/, localPort, myToken, 12000, ltNote);
    if (!ltRes || myToken !== tunnelRunToken) return;
    if (ltRes.ok) {
      tunnelProc = ltRes.proc;
      tunnelStatus = { status: "active", url: ltRes.url, provider: ltRes.provider, note: ltRes.note, message: null, error: null };
      console.log(`  🌍 Online (BunX Localtunnel): ${ltRes.url}${ltNote ? " | " + ltNote : ""}`);
      broadcastTunnelStatus();
      return;
    }
    lastError = ltRes.err || lastError;
  }

  const sshBin = Bun.which("ssh");
  if (sshBin && myToken === tunnelRunToken) {
    const nullHosts = process.platform === "win32" ? "NUL" : "/dev/null";
    const opts = ["-n", "-T", "-o", "StrictHostKeyChecking=no", "-o", `UserKnownHostsFile=${nullHosts}`, "-o", "BatchMode=yes", "-o", "ConnectTimeout=7", "-o", "ServerAliveInterval=25", "-o", "ExitOnForwardFailure=yes"];
    const fallbacks = [
      { label: "Serveo (443)", args: [sshBin, ...opts, "-p", "443", "-R", `80:127.0.0.1:${localPort}`, "serveo.net"], regex: /https:\/\/[a-zA-Z0-9-]+\.(?:serveo\.net|serveousercontent\.com)/ },
      { label: "Pinggy (443)", args: [sshBin, ...opts, "-p", "443", "-R", `0:127.0.0.1:${localPort}`, "free.pinggy.io"], regex: /https:\/\/[a-zA-Z0-9.-]+\.(?:pinggy(?:-free)?\.link|pinggy\.online)/ },
      { label: "Serveo (22)", args: [sshBin, ...opts, "-R", `80:127.0.0.1:${localPort}`, "serveo.net"], regex: /https:\/\/[a-zA-Z0-9-]+\.(?:serveo\.net|serveousercontent\.com)/ },
    ];
    for (const fb of fallbacks) {
      const res = await tryCandidate(fb.label, fb.args, fb.regex, localPort, myToken, 8000);
      if (!res || myToken !== tunnelRunToken) return;
      if (res.ok) { tunnelProc = res.proc; tunnelStatus = { status: "active", url: res.url, provider: fb.label, note: null, message: null, error: null }; console.log(`  🌍 Online Fallback (${fb.label}): ${res.url}`); broadcastTunnelStatus(); return; }
      lastError = res.err || lastError;
    }
  }

  if (myToken !== tunnelRunToken) return;
  tunnelStatus = { status: "error", url: null, provider: null, note: null, message: null, error: lastError || "All online checks failed" };
  console.log(`  ⚠ All online checks failed: ${tunnelStatus.error}`);
  broadcastTunnelStatus();
}

// ============================================================================
// ROOM & LUDO GAME LOOP MANAGER
// ============================================================================
const rooms = new Map();
const clients = new Map();

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}
function generateFourDigitPin() { return String(crypto.randomInt(0, 10000)).padStart(4, "0"); }
function send(ws, payload) { try { if (ws.readyState === 1) ws.send(JSON.stringify(payload)); } catch {} }

function getActiveColorsForSetup(playerCount, colorPref) {
  const count = Math.max(2, Math.min(8, playerCount || 4));
  const pool = count <= 4 ? Ludo.COLORS.slice(0, 4) : Ludo.COLORS.slice(0, count);
  const pref = pool.includes(colorPref) ? colorPref : pool[0];
  if (count === 2) return [pref, pool[(pool.indexOf(pref) + 2) % 4]];
  if (count === 3) { const i0 = pool.indexOf(pref); return [0, 1, 2].map((k) => pool[(i0 + k) % 4]); }
  const i0 = pool.indexOf(pref), res = [];
  for (let k = 0; k < count; k++) res.push(pool[(i0 + k) % count]);
  return res;
}

function getRoomPublicSummary(room) {
  let filled = 0;
  for (const c of room.state.activeColors) if (room.players[c].clientId) filled++;
  return { roomId: room.id, hostName: room.hostName, variant: room.state.variant, teamMode: room.state.teamMode, maxPlayers: room.state.activeColors.length, filledCount: filled, status: room.status };
}
function broadcastRoomsList() {
  const list = [];
  for (const r of rooms.values()) if (r.mode === "lan" && !r.isPrivate && (r.status === "waiting" || r.status === "playing")) list.push(getRoomPublicSummary(r));
  const payload = JSON.stringify({ type: "rooms_list", rooms: list });
  for (const [ws, info] of clients.entries()) if (!info.roomId && ws.readyState === 1) ws.send(payload);
}
function getClientColorsInRoom(room, clientId) {
  const res = [];
  for (const c of room.state.activeColors) if (room.players[c].clientId === clientId) res.push(c);
  return res;
}

function buildGameStatePayload(room, clientId) {
  let filled = 0;
  const playersOut = {};
  for (const c of Ludo.COLORS) {
    const p = room.players[c];
    if (p && p.clientId) filled++;
    playersOut[c] = p ? { name: p.name, isAI: !!p.isAI, connected: !!p.isAI || p.sockets.size > 0 } : { name: "Off", isAI: false, connected: false };
  }
  const turnRemainingMs = room.status === "playing" && room.turnTimeoutSec > 0 && room.turnDeadline ? Math.max(0, room.turnDeadline - Date.now()) : null;
  return {
    type: "game_state", roomId: room.id, mode: room.mode, difficulty: room.difficulty, status: room.status,
    isHost: room.hostClientId === clientId, hostPin: room.mode === "lan" && room.hostClientId === clientId ? room.pin : null,
    yourColors: getClientColorsInRoom(room, clientId), maxPlayers: room.state.activeColors.length, filledCount: filled,
    players: playersOut, state: room.state, turnTimeoutSec: room.turnTimeoutSec, turnRemainingMs,
    canUndo: room.mode !== "lan" && room.snapshots.length > 0 && room.status === "playing",
    rematchVotes: Array.from(room.rematchVotes), lastEvent: room.lastEvent,
  };
}

function broadcastRoomState(room) { for (const [ws, info] of clients.entries()) if (info.roomId === room.id) send(ws, buildGameStatePayload(room, info.clientId)); }
function broadcastRoomChat(room, msg) {
  const payload = JSON.stringify({ type: "chat", ...msg });
  for (const [ws, info] of clients.entries()) if (info.roomId === room.id && ws.readyState === 1) ws.send(payload);
}

function createRoom({
  hostClientId, hostName, mode, playerCount, teamMode, colorPref,
  difficulty, variant, safeStars, safePairs, captureBonus, deployOnOne,
  fullPodium, luckyReroll, turnTimeoutSec, isPrivate, localSeats,
}) {
  const id = generateRoomCode(), pin = mode === "lan" ? generateFourDigitPin() : null;
  let activeColors; const players = {};

  if (mode === "local" && localSeats) {
    activeColors = Ludo.COLORS.filter((c) => localSeats[c] && localSeats[c].type !== "off");
    for (const c of activeColors) {
      const s = localSeats[c];
      players[c] = s.type === "ai"
        ? { clientId: "AI", name: s.name || `${Ludo.COLOR_NAMES[c]} Bot`, isAI: true, sockets: new Set() }
        : { clientId: hostClientId, name: s.name || Ludo.COLOR_NAMES[c], isAI: false, sockets: new Set() };
    }
  } else {
    activeColors = getActiveColorsForSetup(playerCount || 4, colorPref || "red");
    const hostColor = activeColors[0];
    players[hostColor] = { clientId: hostClientId, name: hostName || "Player 1", isAI: false, sockets: new Set() };
    for (let i = 1; i < activeColors.length; i++) {
      const c = activeColors[i];
      players[c] = mode === "ai"
        ? { clientId: "AI", name: `${Ludo.COLOR_NAMES[c]} Bot`, isAI: true, sockets: new Set() }
        : { clientId: null, name: "Waiting...", isAI: false, sockets: new Set() };
    }
  }

  const state = Ludo.createInitialGameState({
    activeColors, variant: variant || "classic", teamMode: !!teamMode,
    safeStars: safeStars !== false, safePairs: !!safePairs, captureBonus: captureBonus !== false,
    deployOnOne: !!deployOnOne, strictSixes: true, fullPodium: !!fullPodium, luckyReroll: !!luckyReroll,
  });

  const room = {
    id, mode, pin, hostClientId, hostName: hostName || "Player 1",
    authorizedClients: new Set([hostClientId]), pinAttempts: new Map(), isPrivate: !!isPrivate,
    difficulty: difficulty || "smart", turnTimeoutSec: Number(turnTimeoutSec) || 0, turnDeadline: null,
    status: mode === "lan" ? "waiting" : "playing", players, state, snapshots: [], rematchVotes: new Set(),
    lastEvent: null, eventSeq: 0, aiTimer: null,
  };
  if (room.status === "playing" && room.turnTimeoutSec > 0) room.turnDeadline = Date.now() + room.turnTimeoutSec * 1000;
  rooms.set(id, room);
  return room;
}

function attachSocketToRoom(ws, info, room) {
  detachSocketFromRoom(ws, info); info.roomId = room.id;
  const owned = getClientColorsInRoom(room, info.clientId);
  if (owned.length > 0) {
    for (const c of owned) room.players[c].sockets.add(ws);
  } else if (room.mode === "lan" && room.status === "waiting") {
    const openColor = room.state.activeColors.find((c) => !room.players[c].clientId);
    if (openColor) {
      room.players[openColor].clientId = info.clientId;
      room.players[openColor].name = info.name || Ludo.COLOR_NAMES[openColor];
      room.players[openColor].sockets.add(ws);
      if (room.state.activeColors.every((c) => !!room.players[c].clientId)) {
        room.status = "playing";
        if (room.turnTimeoutSec > 0) room.turnDeadline = Date.now() + room.turnTimeoutSec * 1000;
      }
    }
  }
  broadcastRoomState(room); broadcastRoomsList(); scheduleAIMoveIfNeeded(room);
}

function detachSocketFromRoom(ws, info) {
  if (!info.roomId) return;
  const room = rooms.get(info.roomId); info.roomId = null; if (!room) return;
  for (const c of room.state.activeColors) room.players[c].sockets.delete(ws);
  let anyHuman = false;
  for (const c of room.state.activeColors) if (!room.players[c].isAI && room.players[c].sockets.size > 0) { anyHuman = true; break; }
  let anySpec = false; for (const o of clients.values()) if (o.roomId === room.id) { anySpec = true; break; }
  if (!anyHuman && !anySpec) { if (room.aiTimer) clearTimeout(room.aiTimer); rooms.delete(room.id); }
  else broadcastRoomState(room);
  broadcastRoomsList();
}

function refreshTurnDeadline(room) {
  if (room.status === "playing" && room.turnTimeoutSec > 0) room.turnDeadline = Date.now() + room.turnTimeoutSec * 1000;
  else room.turnDeadline = null;
}

function saveOfflineMoveSnapshot(room) {
  if (room.mode === "lan") return;
  const turnColor = room.state.activeColors[room.state.turnIndex];
  if (room.players[turnColor]?.isAI) return;
  room.snapshots.push(JSON.parse(JSON.stringify(room.state)));
  if (room.snapshots.length > 25) room.snapshots.shift();
}

function performRoll(room, isReroll = false) {
  if (room.status !== "playing") return;
  if (!isReroll && room.state.phase !== "roll") return;
  const dice = crypto.randomInt(1, 7);
  const res = Ludo.applyDiceRoll(room.state, dice, isReroll);
  if (!res) return;
  room.lastEvent = { id: ++room.eventSeq, type: "roll", dice };
  refreshTurnDeadline(room); broadcastRoomState(room); scheduleAIMoveIfNeeded(room);
}

function performPassNoMoves(room) {
  if (room.status !== "playing" || !Ludo.passNoMovesTurn(room.state)) return false;
  refreshTurnDeadline(room); broadcastRoomState(room); scheduleAIMoveIfNeeded(room); return true;
}

function performMoveToken(room, tokenIndex) {
  if (room.status !== "playing" || room.state.phase !== "move") return false;
  saveOfflineMoveSnapshot(room);
  const res = Ludo.applyTokenMove(room.state, tokenIndex);
  if (!res) { if (room.mode !== "lan") room.snapshots.pop(); return false; }
  room.lastEvent = { id: ++room.eventSeq, type: "move", captured: res.capturedList.length > 0, reachedHome: res.reachedHome, won: res.won };
  if (res.won) room.status = "finished";
  refreshTurnDeadline(room); broadcastRoomState(room);
  if (!res.won) scheduleAIMoveIfNeeded(room);
  return true;
}

function scheduleAIMoveIfNeeded(room) {
  if (room.status !== "playing") return;
  const turnColor = room.state.activeColors[room.state.turnIndex];
  if (!room.players[turnColor]?.isAI) return;
  if (room.aiTimer) clearTimeout(room.aiTimer);
  const delay = room.state.phase === "roll" ? 500 : 600;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    if (!rooms.has(room.id) || room.status !== "playing") return;
    const curColor = room.state.activeColors[room.state.turnIndex];
    if (!room.players[curColor]?.isAI) return;
    if (room.state.phase === "roll") performRoll(room, false);
    else if (room.state.phase === "move") {
      const idx = Ludo.chooseAIMove(room.state, room.difficulty);
      if (idx !== null) performMoveToken(room, idx);
      else if (room.state.canRerollThisTurn) performRoll(room, true);
      else performPassNoMoves(room);
    }
  }, delay);
}

function resetRoomForRematch(room) {
  if (room.aiTimer) clearTimeout(room.aiTimer);
  const st = room.state;
  room.state = Ludo.createInitialGameState({
    activeColors: st.activeColors, variant: st.variant, teamMode: st.teamMode,
    safeStars: st.safeStars, safePairs: st.safePairs, captureBonus: st.captureBonus,
    deployOnOne: st.deployOnOne, strictSixes: st.strictSixes, fullPodium: st.fullPodium, luckyReroll: st.luckyReroll,
  });
  room.snapshots = []; room.status = "playing"; room.rematchVotes.clear(); room.lastEvent = null;
  refreshTurnDeadline(room); broadcastRoomState(room); scheduleAIMoveIfNeeded(room);
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.status === "playing" && room.turnTimeoutSec > 0 && room.turnDeadline && now >= room.turnDeadline) {
      if (room.state.phase === "roll") performRoll(room, false);
      else if (room.state.phase === "move") {
        const idx = Ludo.chooseAIMove(room.state, "smart");
        if (idx !== null) performMoveToken(room, idx);
        else performPassNoMoves(room);
      }
    }
  }
}, 500);

function startBunServer(portToTry) {
  return Bun.serve({
    hostname: "0.0.0.0",
    port: portToTry,
    fetch(req, serverInstance) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") { if (serverInstance.upgrade(req)) return undefined; return new Response("WS failed", { status: 400 }); }
      if (url.pathname === "/api/info") {
        return Response.json({ port: serverInstance.port, lanEntries: getLanIPv4Addresses().map((x) => ({ iface: x.iface, url: `http://${x.address}:${serverInstance.port}` })), tunnel: tunnelStatus, rooms: rooms.size });
      }
      if (url.pathname === "/" || url.pathname === "/index.html") return new Response(HTML_PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      return new Response("Not Found", { status: 404 });
    },
    websocket: {
      perMessageDeflate: true,
      idleTimeout: 0,
      sendPings: false,
      open(ws) { clients.set(ws, { clientId: crypto.randomUUID(), name: "Player", roomId: null }); },
      message(ws, raw) {
        let msg; try { msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()); } catch { return; }
        const info = clients.get(ws); if (!info) return;

        if (msg.type === "ping") { send(ws, { type: "pong", ts: msg.ts }); return; }

        if (msg.type === "hello") {
          if (typeof msg.clientId === "string" && msg.clientId.length >= 8) info.clientId = msg.clientId;
          if (typeof msg.name === "string" && msg.name.trim()) info.name = msg.name.trim().slice(0, 20);
          send(ws, { type: "welcome", clientId: info.clientId, lanEntries: getLanIPv4Addresses().map((x) => ({ iface: x.iface, url: `http://${x.address}:${server.port}` })), tunnel: tunnelStatus, port: server.port });
          broadcastRoomsList(); return;
        }
        if (msg.type === "start_tunnel") { startPublicTunnel(server.port, false); return; }
        if (msg.type === "repair_tunnel") { startPublicTunnel(server.port, true); return; }
        if (msg.type === "stop_tunnel") { stopPublicTunnel(); return; }
        if (msg.type === "set_custom_url") { const u = typeof msg.url === "string" ? msg.url.trim().replace(/\/+$/, "") : ""; customPublicUrl = u || null; stopPublicTunnel(); return; }

        if (msg.type === "create_game") {
          if (typeof msg.name === "string" && msg.name.trim()) info.name = msg.name.trim().slice(0, 20);
          const mode = msg.mode === "lan" ? "lan" : msg.mode === "local" ? "local" : "ai";
          const room = createRoom({
            hostClientId: info.clientId, hostName: info.name, mode,
            playerCount: Number(msg.playerCount) || 4, teamMode: !!msg.teamMode,
            colorPref: msg.colorPref || "red", difficulty: msg.difficulty || "smart",
            variant: msg.variant || "classic", safeStars: msg.safeStars !== false,
            safePairs: !!msg.safePairs, captureBonus: msg.captureBonus !== false,
            deployOnOne: !!msg.deployOnOne, fullPodium: !!msg.fullPodium,
            luckyReroll: !!msg.luckyReroll, turnTimeoutSec: Number(msg.turnTimeoutSec) || 0,
            isPrivate: !!msg.isPrivate, localSeats: msg.localSeats || null,
          });
          attachSocketToRoom(ws, info, room); return;
        }

        if (msg.type === "join_room") {
          if (typeof msg.name === "string" && msg.name.trim()) info.name = msg.name.trim().slice(0, 20);
          const code = String(msg.roomId || "").trim().toUpperCase(), room = rooms.get(code);
          if (!room) { send(ws, { type: "error", message: `Party "${code}" not found.` }); return; }

          if (room.mode === "lan" && !room.authorizedClients.has(info.clientId)) {
            const now = Date.now(), tracker = room.pinAttempts.get(info.clientId) || { count: 0, lockedUntil: 0 };
            if (tracker.lockedUntil > now) { send(ws, { type: "pin_error", roomId: room.id, hostName: room.hostName, message: `Wait ${Math.ceil((tracker.lockedUntil - now) / 1000)}s.` }); return; }
            const enteredPin = typeof msg.pin === "string" ? msg.pin.trim() : "";
            if (!enteredPin) { send(ws, { type: "pin_required", roomId: room.id, hostName: room.hostName }); return; }
            if (enteredPin !== room.pin) {
              tracker.count += 1; if (tracker.count >= 5) { tracker.lockedUntil = now + 15000; tracker.count = 0; }
              room.pinAttempts.set(info.clientId, tracker);
              send(ws, { type: "pin_error", roomId: room.id, hostName: room.hostName, message: tracker.lockedUntil > now ? "Too many attempts. Wait 15s." : "Incorrect 4-digit PIN." });
              return;
            }
            room.pinAttempts.delete(info.clientId); room.authorizedClients.add(info.clientId);
          }

          const existing = getClientColorsInRoom(room, info.clientId);
          for (const c of existing) room.players[c].name = info.name;
          attachSocketToRoom(ws, info, room); return;
        }

        if (msg.type === "leave_room") { detachSocketFromRoom(ws, info); return; }

        const room = info.roomId ? rooms.get(info.roomId) : null; if (!room) return;
        const myColors = getClientColorsInRoom(room, info.clientId);

        if (msg.type === "fill_bots_and_start") {
          if (room.mode !== "lan" || room.status !== "waiting" || room.hostClientId !== info.clientId) return;
          for (const c of room.state.activeColors) {
            if (!room.players[c].clientId) room.players[c] = { clientId: "AI", name: `${Ludo.COLOR_NAMES[c]} Bot`, isAI: true, sockets: new Set() };
          }
          room.status = "playing"; refreshTurnDeadline(room); broadcastRoomState(room); broadcastRoomsList(); scheduleAIMoveIfNeeded(room); return;
        }

        if (msg.type === "claim_seat") {
          if (room.mode !== "lan" || myColors.length > 0 || !room.authorizedClients.has(info.clientId)) return;
          if (typeof msg.name === "string" && msg.name.trim()) info.name = msg.name.trim().slice(0, 20);
          const openSeat = room.state.activeColors.find((c) => !room.players[c].isAI && room.players[c].sockets.size === 0);
          if (openSeat) {
            room.players[openSeat].clientId = info.clientId; room.players[openSeat].name = info.name; room.players[openSeat].sockets.add(ws);
            broadcastRoomState(room);
          }
          return;
        }

        if (msg.type === "undo") {
          if (room.mode === "lan" || room.status !== "playing" || room.snapshots.length === 0) return;
          if (room.aiTimer) clearTimeout(room.aiTimer);
          room.state = room.snapshots.pop(); refreshTurnDeadline(room); broadcastRoomState(room); return;
        }
        if (msg.type === "roll_dice") {
          const turnColor = room.state.activeColors[room.state.turnIndex];
          if (!myColors.includes(turnColor)) return;
          performRoll(room, false); return;
        }
        if (msg.type === "reroll_dice") {
          const turnColor = room.state.activeColors[room.state.turnIndex];
          if (!myColors.includes(turnColor)) return;
          performRoll(room, true); return;
        }
        if (msg.type === "pass_turn") {
          const turnColor = room.state.activeColors[room.state.turnIndex];
          if (!myColors.includes(turnColor)) return;
          performPassNoMoves(room); return;
        }
        if (msg.type === "move_token") {
          const turnColor = room.state.activeColors[room.state.turnIndex];
          if (!myColors.includes(turnColor)) return;
          performMoveToken(room, Number(msg.tokenIndex)); return;
        }
        if (msg.type === "request_rematch") {
          if (room.status !== "finished" || myColors.length === 0) return;
          if (room.mode !== "lan") { resetRoomForRematch(room); return; }
          for (const c of myColors) room.rematchVotes.add(c);
          const humanSeats = room.state.activeColors.filter((c) => !room.players[c].isAI);
          if (humanSeats.every((c) => room.rematchVotes.has(c))) resetRoomForRematch(room); else broadcastRoomState(room);
          return;
        }
        if (msg.type === "chat") {
          if (typeof msg.text !== "string") return;
          const clean = msg.text.trim().slice(0, 200); if (!clean) return;
          broadcastRoomChat(room, { sender: info.name, text: clean, ts: Date.now() });
        }
      },
      close(ws) { const info = clients.get(ws); if (info) { detachSocketFromRoom(ws, info); clients.delete(ws); } },
    },
  });
}

let server = null;
const maxAttempts = explicitPort ? 1 : 10;
for (let attempt = 0; attempt < maxAttempts; attempt++) {
  try { server = startBunServer(preferredPort + attempt); break; }
  catch (err) { if (attempt === maxAttempts - 1) throw err; }
}

const cleanupAndExit = () => { if (tunnelProc) { try { tunnelProc.kill(); } catch {} } process.exit(0); };
process.on("SIGINT", cleanupAndExit);
process.on("SIGTERM", cleanupAndExit);

const localUrl = `http://localhost:${server.port}`;
const lanIps = getLanIPv4Addresses();

console.log("\n======================================================");
console.log("  🎲  Bun Ludo 2-8P Running (made by aliplayz24-arch)");
console.log("======================================================");
console.log(`  OS       : ${process.platform} (${os.arch()})`);
console.log(`  Local    : ${localUrl}`);
if (lanIps.length > 0) for (const item of lanIps) console.log(`  LAN (${item.iface}): http://${item.address}:${server.port}`);
if (customPublicUrl) console.log(`  🌍 Online : ${customPublicUrl}`);
console.log("======================================================\n");

if (shouldOpen) openBrowserCrossPlatform(localUrl);
if (!lanOnly && (!customPublicUrl || tunnelToken)) startPublicTunnel(server.port, false);


