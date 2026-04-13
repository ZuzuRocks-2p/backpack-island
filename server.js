const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname)));

const sessions = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function generateId() {
  return Math.random().toString(36).substring(2, 10);
}

function createSession(ws) {
  let code;
  do { code = generateCode(); } while (sessions.has(code));
  const hostId = generateId();
  const session = {
    code,
    hostId,
    apiKey: null,
    players: new Map(),
    phase: 'lobby',
    day: 0,
    maxDays: 10,
    turnOrder: [],
    currentTurnIndex: 0,
    morningNarrations: [],
    overnightEvent: null,
    campSummary: null,
    dayLog: [],
    camp: {
      improvements: [],
      inventory: [],
      description: 'A stretch of beach littered with shipwreck debris.'
    }
  };
  sessions.set(code, session);
  return { session, hostId };
}

function createPlayer(id, ws) {
  return {
    id,
    name: null,
    emoji: null,
    health: 100,
    hunger: 100,
    thirst: 100,
    morale: 100,
    isLost: false,
    isConnected: true,
    ws,
    hasConjured: false,
    hasExplored: false,
    consumedToday: false,
    explorationData: null
  };
}

function send(ws, msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(session, msg, excludeId) {
  const data = JSON.stringify(msg);
  session.players.forEach((p, id) => {
    if (id !== excludeId && p.isConnected && p.ws && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(data);
    }
  });
}

function getPublicState(session) {
  const players = [];
  session.players.forEach((p, id) => {
    players.push({
      id, name: p.name, emoji: p.emoji,
      health: p.health, hunger: p.hunger, thirst: p.thirst, morale: p.morale,
      isLost: p.isLost, isConnected: p.isConnected,
      hasConjured: p.hasConjured, hasExplored: p.hasExplored, consumedToday: p.consumedToday
    });
  });
  return {
    code: session.code,
    hostId: session.hostId,
    phase: session.phase,
    day: session.day,
    maxDays: session.maxDays,
    players,
    camp: session.camp,
    turnOrder: session.turnOrder,
    currentTurnIndex: session.currentTurnIndex,
    morningNarrations: session.morningNarrations,
    overnightEvent: session.overnightEvent,
    campSummary: session.campSummary,
    dayLog: session.dayLog
  };
}

function broadcastState(session) {
  session.players.forEach((player) => {
    if (!player.isConnected || !player.ws) return;
    const state = getPublicState(session);
    if (player.explorationData) state.myExploration = player.explorationData;
    send(player.ws, { type: 'state_update', state });
  });
}

async function callAI(apiKey, prompt) {
  const models = [
    'meta-llama/llama-3.2-3b-instruct:free',
    'google/gemma-2-9b-it:free'
  ];

  for (const model of models) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'http://localhost:3000',
          'X-Title': 'Backpack Island'
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 220,
          temperature: 0.85
        })
      });

      if (!response.ok) {
        const err = await response.text();
        console.error(`AI error (${model}):`, response.status, err);
        continue;
      }

      const data = await response.json();
      return data.choices?.[0]?.message?.content || null;
    } catch (e) {
      console.error(`AI fetch error (${model}):`, e.message);
    }
  }
  return null;
}

const LOCATIONS = [
  'the dense jungle interior',
  'the rocky sea cliffs',
  'the hidden sea cove',
  'the crumbling ancient ruins',
  'the misty mangrove swamp',
  'the black volcanic field',
  'the abandoned shipwreck hull',
  'the whispering bamboo grove'
];

async function handleConjure(session, playerId, itemText) {
  const player = session.players.get(playerId);
  if (!player || session.phase !== 'morning') return;

  const currentTurnId = session.turnOrder[session.currentTurnIndex];
  if (currentTurnId !== playerId) {
    send(player.ws, { type: 'error', message: "It's not your turn to conjure." });
    return;
  }
  if (player.hasConjured) {
    send(player.ws, { type: 'error', message: 'You already conjured today.' });
    return;
  }

  player.hasConjured = true;
  send(player.ws, { type: 'conjuring' });

  let narration = `${player.name} reaches into the glowing backpack and withdraws ${itemText}. It hums with strange energy.`;

  const prompt = `Supernatural island survival game. A magical backpack is conjured from.
Player ${player.emoji} ${player.name} reaches in and pulls out: "${itemText}"
Camp inventory: ${session.camp.inventory.slice(-5).join(', ') || 'nothing yet'}
Respond in exactly 2-3 sentences: what appears and what supernatural or practical thing it can do. Be imaginative and slightly ominous. Do not use quotation marks.`;

  const aiResult = await callAI(session.apiKey, prompt);
  if (aiResult) narration = aiResult;

  session.camp.inventory.push(itemText);
  player.morale = Math.min(100, player.morale + 5);

  session.morningNarrations.push({
    playerId, playerName: player.name, playerEmoji: player.emoji,
    item: itemText, narration
  });

  session.currentTurnIndex++;

  // Skip lost players
  while (
    session.currentTurnIndex < session.turnOrder.length &&
    session.players.get(session.turnOrder[session.currentTurnIndex])?.isLost
  ) {
    session.currentTurnIndex++;
  }

  if (session.currentTurnIndex >= session.turnOrder.length) {
    await startDayPhase(session);
  } else {
    broadcastState(session);
  }
}

async function startDayPhase(session) {
  session.phase = 'day';
  session.dayLog = [];
  session.players.forEach(p => {
    p.hasExplored = false;
    p.explorationData = null;
  });
  broadcastState(session);

  // Generate exploration for each active player concurrently
  const promises = [];
  session.players.forEach((player) => {
    if (!player.isLost && player.isConnected) {
      promises.push(generateExploration(session, player));
    }
  });
  await Promise.all(promises);
  broadcastState(session);
}

async function generateExploration(session, player) {
  const location = LOCATIONS[Math.floor(Math.random() * LOCATIONS.length)];

  const prompt = `Supernatural island survival game, day ${session.day}. The island is sentient and feeds on fear.
Player ${player.emoji} ${player.name} (Health:${player.health} Hunger:${player.hunger} Thirst:${player.thirst} Morale:${player.morale}) ventures into ${location}.
Camp has: ${session.camp.inventory.slice(-4).join(', ') || 'basic supplies'}.
Write a tense 2-sentence supernatural encounter, then exactly 3 choices. Use this exact format:
ENCOUNTER: [2 sentences describing what happens]
A) [choice]
B) [choice]
C) [choice]`;

  let encounter = `You venture into ${location}. The air grows thick and the shadows seem to lean toward you.`;
  let choices = ['Search for food and resources', 'Look for other survivors or clues', 'Find high ground to scout the island'];

  const aiResult = await callAI(session.apiKey, prompt);
  if (aiResult) {
    const lines = aiResult.split('\n').map(l => l.trim()).filter(Boolean);
    const encLine = lines.find(l => l.toUpperCase().startsWith('ENCOUNTER:'));
    if (encLine) encounter = encLine.replace(/^ENCOUNTER:\s*/i, '');
    const parsed = lines.filter(l => /^[ABC]\)/i.test(l)).map(l => l.replace(/^[ABC]\)\s*/i, ''));
    if (parsed.length >= 3) choices = parsed.slice(0, 3);
  }

  player.explorationData = {
    location,
    encounter,
    choices,
    resolved: false,
    result: null,
    choiceMade: null
  };
}

async function handleExplorationChoice(session, playerId, choiceIndex) {
  const player = session.players.get(playerId);
  if (!player || session.phase !== 'day' || player.hasExplored) return;
  if (!player.explorationData || choiceIndex < 0 || choiceIndex > 2) return;

  const choice = player.explorationData.choices[choiceIndex];
  player.explorationData.choiceMade = choiceIndex;

  send(player.ws, { type: 'resolving_choice' });

  const prompt = `Supernatural island survival game. Player ${player.emoji} ${player.name} in ${player.explorationData.location}.
Situation: ${player.explorationData.encounter}
Player chose: "${choice}"
Write 2 sentences describing what happens. Include ONE or TWO stat changes using exact format: (Health +10) or (Hunger +20) or (Thirst +25) or (Morale -15). Keep numbers between -30 and +30. If they find water or food, use Thirst or Hunger gains.`;

  let result = `You ${choice.toLowerCase()}. The island seems to take note of your decision.`;
  let healthDelta = 0, hungerDelta = 0, thirstDelta = 0, moraleDelta = 0;

  const aiResult = await callAI(session.apiKey, prompt);
  if (aiResult) {
    result = aiResult;
    const hm = result.match(/Health\s*([+-]\d+)/i);
    const hum = result.match(/Hunger\s*([+-]\d+)/i);
    const tm = result.match(/Thirst\s*([+-]\d+)/i);
    const mm = result.match(/Morale\s*([+-]\d+)/i);
    if (hm) healthDelta = parseInt(hm[1]);
    if (hum) hungerDelta = parseInt(hum[1]);
    if (tm) thirstDelta = parseInt(tm[1]);
    if (mm) moraleDelta = parseInt(mm[1]);
  } else {
    // Fallback random outcome
    const outcomes = [
      { h: 0, hu: 20, t: 0,  m: 10,  text: 'You find some food and feel better.' },
      { h: 0, hu: 0,  t: 25, m: 5,   text: 'You find a freshwater spring hidden in the undergrowth.' },
      { h: -10, hu: 0, t: 0, m: -10, text: 'The island pushes back. You retreat, shaken.' },
      { h: 5, hu: 0,  t: 0,  m: 15,  text: 'A moment of clarity. You feel stronger.' }
    ];
    const o = outcomes[Math.floor(Math.random() * outcomes.length)];
    result = o.text; healthDelta = o.h; hungerDelta = o.hu; thirstDelta = o.t; moraleDelta = o.m;
  }

  // Clamp deltas
  healthDelta = Math.max(-30, Math.min(30, healthDelta));
  hungerDelta = Math.max(-30, Math.min(30, hungerDelta));
  thirstDelta = Math.max(-30, Math.min(30, thirstDelta));
  moraleDelta = Math.max(-30, Math.min(30, moraleDelta));

  // Natural decay from a day of exertion
  hungerDelta -= 10;
  thirstDelta -= 10;

  player.health = Math.max(1, Math.min(100, player.health + healthDelta));
  player.hunger = Math.max(0, Math.min(100, player.hunger + hungerDelta));
  player.thirst = Math.max(0, Math.min(100, player.thirst + thirstDelta));
  player.morale = Math.max(0, Math.min(100, player.morale + moraleDelta));

  // If they gained hunger or thirst, they ate or drank — mark consumed
  if (hungerDelta > -10 || thirstDelta > -10) player.consumedToday = true;

  // Becoming lost
  if (player.hunger <= 0) {
    player.isLost = true;
    result += ` Overcome by hunger and exhaustion, ${player.emoji} ${player.name} collapses — lost on the island!`;
    player.hunger = 0;
  } else if (player.thirst <= 0) {
    player.isLost = true;
    result += ` Parched beyond endurance, ${player.emoji} ${player.name} staggers into the jungle — lost!`;
    player.thirst = 0;
  } else if (player.morale <= 0) {
    player.isLost = true;
    result += ` The island's psychic grip overwhelms ${player.emoji} ${player.name}, who wanders off in a daze — lost!`;
  }

  player.explorationData.result = result;
  player.explorationData.resolved = true;
  player.hasExplored = true;

  session.dayLog.push({
    player: `${player.emoji} ${player.name}`,
    location: player.explorationData.location,
    result: result.substring(0, 120)
  });

  // Send personal update
  send(player.ws, {
    type: 'exploration_result',
    result,
    stats: { health: player.health, hunger: player.hunger, thirst: player.thirst, morale: player.morale },
    isLost: player.isLost
  });

  // Check if all active players are done
  let allDone = true;
  session.players.forEach(p => {
    if (!p.isLost && p.isConnected && !p.hasExplored) allDone = false;
  });
  // Lost players who haven't explored yet are also "done"
  session.players.forEach(p => {
    if (p.isLost && !p.hasExplored) p.hasExplored = true;
  });

  broadcastState(session);

  if (allDone) {
    // Small delay so players see their result
    setTimeout(() => startEveningPhase(session), 3000);
  }
}

async function startEveningPhase(session) {
  session.phase = 'evening';

  const playerSummaries = [];
  session.players.forEach(p => {
    playerSummaries.push(`${p.emoji} ${p.name}: H${p.health} Hu${p.hunger} T${p.thirst} M${p.morale}${p.isLost ? ' [LOST]' : ''}`);
  });

  // Apply health degradation for players who didn't eat or drink today
  session.players.forEach(p => {
    if (!p.isLost && !p.consumedToday) {
      p.health = Math.max(1, p.health - 15);
    }
  });

  const totalMorale = [...session.players.values()].reduce((s, p) => s + p.morale, 0);
  const avgMorale = Math.round(totalMorale / session.players.size);
  const lostCount = [...session.players.values()].filter(p => p.isLost).length;

  const prompt = `Supernatural island survival game. End of day ${session.day} of ${session.maxDays}.
Players: ${playerSummaries.join('; ')}.
Camp: ${session.camp.improvements.join(', ') || 'bare beach'}, inventory: ${session.camp.inventory.slice(-5).join(', ') || 'nothing'}.
Average morale: ${avgMorale}/100. Lost players: ${lostCount}.
The island is sentient and gets more dangerous when morale is low.
Write 3 sentences: an atmospheric overnight event that happens to the camp. ${avgMorale < 35 ? 'Morale is very low — make it threatening and supernatural.' : avgMorale < 60 ? 'Make it eerie but survivable.' : 'Make it strange but manageable.'}`;

  let overnightEvent = avgMorale < 35
    ? 'The island howls through the night. Shadows with no source press against the edges of camp, draining warmth and hope.'
    : 'Strange lights drift offshore as you sleep. In the morning, some of your supplies have been rearranged, as if inspected.';

  const aiResult = await callAI(session.apiKey, prompt);
  if (aiResult) overnightEvent = aiResult;

  session.overnightEvent = overnightEvent;

  // Apply overnight effects
  if (avgMorale < 35) {
    session.players.forEach(p => {
      if (!p.isLost) {
        p.health = Math.max(1, p.health - 8);
        p.morale = Math.max(0, p.morale - 8);
      }
    });
  } else if (avgMorale > 70) {
    session.players.forEach(p => {
      if (!p.isLost) p.morale = Math.min(100, p.morale + 5);
    });
  }

  // Generate camp summary
  const summaryPrompt = `Island survival game. Day ${session.day} summary for the camp log.
Events: ${session.dayLog.map(l => `${l.player} in ${l.location}: ${l.result}`).join(' | ')}.
Morning conjures: ${session.morningNarrations.map(n => `${n.playerEmoji} ${n.playerName} conjured ${n.item}`).join(', ')}.
Write 2 sentences: a brief dramatic camp log entry for this day.`;

  let campSummary = `Day ${session.day} ends with the survivors gathered around what shelter they have.`;
  const summaryResult = await callAI(session.apiKey, summaryPrompt);
  if (summaryResult) campSummary = summaryResult;
  session.campSummary = campSummary;

  // Check win/lose
  const allPresent = [...session.players.values()].every(p => !p.isLost);
  if (session.day >= session.maxDays) {
    session.phase = allPresent ? 'won' : 'lost';
  }

  broadcastState(session);
}

async function startNewDay(session) {
  session.day++;
  session.phase = 'morning';
  session.morningNarrations = [];
  session.overnightEvent = null;
  session.campSummary = null;
  session.dayLog = [];

  session.players.forEach(p => {
    p.hasConjured = false;
    p.hasExplored = false;
    p.consumedToday = false;
    p.explorationData = null;
  });

  // Turn order: only non-lost, connected players, shuffled
  const active = [...session.players.keys()].filter(id => {
    const p = session.players.get(id);
    return !p.isLost && p.isConnected;
  });
  session.turnOrder = active.sort(() => Math.random() - 0.5);
  session.currentTurnIndex = 0;

  if (session.camp.improvements.length > 0) {
    session.camp.description = `A beach camp with ${session.camp.improvements.join(', ')}. Shipwreck timber frames the perimeter.`;
  }

  broadcastState(session);
}

wss.on('connection', (ws) => {
  let sessionCode = null;
  let playerId = null;

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case 'create_session': {
        const { session, hostId } = createSession(ws);
        playerId = hostId;
        sessionCode = session.code;
        session.players.set(hostId, createPlayer(hostId, ws));
        send(ws, { type: 'session_created', code: session.code, playerId: hostId });
        broadcastState(session);
        break;
      }

      case 'join_session': {
        const code = (msg.code || '').toUpperCase().trim();
        const session = sessions.get(code);
        if (!session) { send(ws, { type: 'error', message: 'Session not found. Check your code.' }); return; }
        if (session.phase !== 'lobby') { send(ws, { type: 'error', message: 'Game already in progress.' }); return; }
        if (session.players.size >= 8) { send(ws, { type: 'error', message: 'Session is full (max 8 players).' }); return; }
        playerId = generateId();
        sessionCode = code;
        session.players.set(playerId, createPlayer(playerId, ws));
        send(ws, { type: 'joined_session', code, playerId });
        broadcastState(session);
        break;
      }

      case 'set_avatar': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId) return;
        const player = session.players.get(playerId);
        if (!player) return;
        player.name = (msg.name || 'Survivor').trim().substring(0, 20);
        player.emoji = msg.emoji || '🧑';
        broadcastState(session);
        break;
      }

      case 'start_game': {
        const session = sessions.get(sessionCode);
        if (!session || session.hostId !== playerId) return;
        if (!msg.apiKey) { send(ws, { type: 'error', message: 'OpenRouter API key required.' }); return; }
        let allReady = true;
        session.players.forEach(p => { if (!p.name) allReady = false; });
        if (!allReady) { send(ws, { type: 'error', message: 'All players must set their name and emoji first.' }); return; }
        session.apiKey = msg.apiKey.trim();
        session.maxDays = [5, 10, 15, 20].includes(msg.maxDays) ? msg.maxDays : 10;
        await startNewDay(session);
        break;
      }

      case 'conjure': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId || !msg.item) return;
        await handleConjure(session, playerId, String(msg.item).substring(0, 60));
        break;
      }

      case 'exploration_choice': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId) return;
        await handleExplorationChoice(session, playerId, Number(msg.choiceIndex));
        break;
      }

      case 'next_day': {
        const session = sessions.get(sessionCode);
        if (!session || session.hostId !== playerId) return;
        if (session.phase === 'evening') await startNewDay(session);
        break;
      }

      case 'rescue_player': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId || session.phase !== 'evening') return;
        const rescuer = session.players.get(playerId);
        const target = session.players.get(msg.targetId);
        if (!rescuer || !target || !target.isLost || rescuer.isLost) return;
        rescuer.morale = Math.max(0, rescuer.morale - 20);
        target.isLost = false;
        target.health = Math.max(target.health, 20);
        target.morale = Math.max(target.morale, 20);
        session.dayLog.push({
          player: `${rescuer.emoji} ${rescuer.name}`,
          location: 'camp',
          result: `rescued ${target.emoji} ${target.name} from the island's grip!`
        });
        broadcast(session, {
          type: 'narrative',
          text: `${rescuer.emoji} ${rescuer.name} goes back for ${target.emoji} ${target.name} and brings them home.`
        });
        broadcastState(session);
        break;
      }

      case 'consume_daily': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId) return;
        const player = session.players.get(playerId);
        if (!player || player.isLost || player.consumedToday) return;
        player.consumedToday = true;
        if (msg.consumeType === 'eat') {
          player.hunger = Math.min(100, player.hunger + 25);
        } else {
          player.thirst = Math.min(100, player.thirst + 25);
        }
        broadcastState(session);
        break;
      }

      case 'improve_camp': {
        const session = sessions.get(sessionCode);
        if (!session || !playerId || session.phase !== 'evening') return;
        const imp = (msg.improvement || '').trim().substring(0, 30);
        if (imp && !session.camp.improvements.includes(imp) && session.camp.improvements.length < 8) {
          session.camp.improvements.push(imp);
          broadcastState(session);
        }
        break;
      }

      case 'ping': {
        send(ws, { type: 'pong' });
        break;
      }
    }
  });

  ws.on('close', () => {
    const session = sessions.get(sessionCode);
    if (session && playerId) {
      const player = session.players.get(playerId);
      if (player) { player.isConnected = false; player.ws = null; }
      broadcastState(session);
      setTimeout(() => {
        const s = sessions.get(sessionCode);
        if (s && ![...s.players.values()].some(p => p.isConnected)) {
          sessions.delete(sessionCode);
          console.log(`Session ${sessionCode} cleaned up.`);
        }
      }, 10 * 60 * 1000);
    }
  });

  ws.on('error', (e) => console.error('WS error:', e.message));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🏝  Backpack Island running at http://localhost:${PORT}\n`);
});
