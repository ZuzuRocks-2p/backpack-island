# A Backpack on an Island

A cooperative multiplayer survival game for 1–8 players. You wake on a beach with no memory. The only intact object is a glowing magical backpack. Survive on a sentient, supernatural island that feeds on low morale.

## Setup

### Requirements
- Node.js 18+ (uses built-in `fetch`)
- An [OpenRouter](https://openrouter.ai) account (free tier works)

### Install & Run

```bash
npm install
npm start
```

The server starts at **http://localhost:3000**

Open that URL in any browser (desktop or mobile). Share the URL with other players on the same network, or expose it via a tunnel like [ngrok](https://ngrok.com) for remote play.

## How to Play

### Host Setup
1. Open http://localhost:3000
2. Click **HOST A GAME**
3. Set your survivor name and pick an emoji icon
4. Paste your **OpenRouter API key** (get one free at openrouter.ai — it stays server-side)
5. Choose how many days to survive (5 / 10 / 15 / 20)
6. Share the 4-letter **session code** with other players
7. Click **BEGIN SURVIVAL** when everyone is ready

### Joining
1. Open http://localhost:3000
2. Click **JOIN GAME**
3. Enter the 4-letter session code
4. Set your name and emoji

### Game Phases

**Morning — Conjuring**
Players take turns (in random order) typing what they want to conjure from the magical backpack. The AI narrates what appears. Items go into the shared camp inventory.

**Day — Exploration**
Each player independently explores a random part of the island. You'll get a supernatural encounter and three choices. Your decision affects your stats and may affect the shared world.

**Evening — Camp**
Everyone returns to camp. The AI generates an overnight island event. The host can start the next day. Players can:
- Add improvements to camp (fire pit, shelter, etc.)
- Rescue lost players (costs 20 Morale)

### Stats
- **Health** (0–100) — Physical condition
- **Hunger** (0–100) — Decreases each day; find food or suffer
- **Morale** (0–100) — The island gets more dangerous when this is low

If Hunger or Morale hits 0, that player becomes **Lost** and must be rescued by another player before the final day.

### Winning
All players must be present (not lost) on the final day. If any player is still lost when the last day ends, everyone loses.

## Tech Stack
- **Backend**: Node.js + Express + ws (WebSockets)
- **Frontend**: Single `index.html` — plain HTML/CSS/JS, no frameworks
- **AI**: OpenRouter API (llama-3.2-3b or gemma-2-9b, free tier)
- **State**: In-memory only — no database

## Notes
- All game state lives in server memory; restarting the server ends all games
- API key is stored per-session in memory only, never written to disk
- Works on iPhone/iPad/desktop — fully responsive
- Oregon Trail–inspired pixel aesthetic with CSS-only scene art
