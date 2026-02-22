const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const publicPath = path.join(__dirname, 'public');
console.log('[Cosmo Arena] __dirname:', __dirname);
console.log('[Cosmo Arena] public path:', publicPath);
console.log('[Cosmo Arena] public exists:', fs.existsSync(publicPath));

app.use(express.static(publicPath));

app.get('/', (req, res) => {
  const indexPath = path.join(publicPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(500).send(
      `<h1>public/index.html not found</h1>
       <p>__dirname: ${__dirname}</p>
       <p>Looking in: ${indexPath}</p>
       <p>Files in __dirname: ${fs.readdirSync(__dirname).join(', ')}</p>`
    );
  }
});

const PORT = process.env.PORT || 3000;

const rooms = new Map();

function createRoom(id, mode) {
  return {
    id,
    mode,
    players: new Map(),
    enemies: [],
    enemyIdCounter: 0,
    wave: 0,
    killCount: 0,
    bossActive: false,
    bossLevel: 0,
    difficulty: 1,
    spawnTimer: 0,
    lastUpdate: Date.now(),
    state: 'waiting'
  };
}

function getSpawnPos(room) {
  const side = Math.floor(Math.random() * 4);
  const W = 2000, H = 2000;
  switch (side) {
    case 0: return { x: Math.random() * W, y: -40 };
    case 1: return { x: W + 40, y: Math.random() * H };
    case 2: return { x: Math.random() * W, y: H + 40 };
    case 3: return { x: -40, y: Math.random() * H };
  }
}

const ENEMY_POOL = [
  'scout','kamikaze','tank','rifleman','divider','sniper','shieldBearer',
  'healer','spawner','teleporter','ghost','bomber','charger','orbiter',
  'zigzagger','cluster','leech','reflector','sprinter','juggernaut',
  'parasite','mimic','stalker','acid','phaser','swarm'
];

function pickEnemyType(difficulty) {
  const maxIdx = Math.min(ENEMY_POOL.length, 5 + Math.floor(difficulty * 2));
  return ENEMY_POOL[Math.floor(Math.random() * maxIdx)];
}

function spawnEnemyForRoom(room) {
  const pos = getSpawnPos(room);
  const type = pickEnemyType(room.difficulty);
  const id = ++room.enemyIdCounter;
  const enemy = { id, type, x: pos.x, y: pos.y, hp: 1, active: true };
  room.enemies.push(enemy);
  return enemy;
}

function updateRoom(room) {
  const now = Date.now();
  const dt = (now - room.lastUpdate) / 1000;
  room.lastUpdate = now;

  if (room.state !== 'playing' || room.players.size === 0) return;

  room.spawnTimer -= dt;
  if (room.spawnTimer <= 0 && !room.bossActive) {
    const count = Math.min(3 + Math.floor(room.difficulty), 8);
    const spawned = [];
    for (let i = 0; i < count; i++) {
      spawned.push(spawnEnemyForRoom(room));
    }
    io.to(room.id).emit('enemiesSpawned', spawned);
    room.spawnTimer = Math.max(1, 3 - room.difficulty * 0.15);
  }

  room.enemies = room.enemies.filter(e => e.active);
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let playerId = socket.id;

  socket.on('createRoom', ({ mode }, cb) => {
    const roomId = 'room_' + Math.random().toString(36).substr(2, 6);
    const room = createRoom(roomId, mode);
    rooms.set(roomId, room);
    cb({ roomId });
  });

  socket.on('joinRoom', ({ roomId, playerName }, cb) => {
    const room = rooms.get(roomId);
    if (!room) return cb({ error: 'Room not found' });
    if (room.players.size >= 4) return cb({ error: 'Room full' });

    socket.join(roomId);
    currentRoom = roomId;

    const playerData = {
      id: playerId,
      name: playerName || 'Player',
      x: 1000, y: 1000,
      angle: 0,
      hp: 100, maxHp: 100,
      weapon: 0,
      kills: 0,
      alive: true
    };
    room.players.set(playerId, playerData);

    cb({ success: true, players: Array.from(room.players.values()), roomId });
    socket.to(roomId).emit('playerJoined', playerData);

    if (room.players.size >= 1 && room.state === 'waiting') {
      room.state = 'playing';
      room.lastUpdate = Date.now();
      io.to(roomId).emit('gameStart', { mode: room.mode });
    }
  });

  socket.on('playerUpdate', (data) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    const player = room.players.get(playerId);
    if (!player) return;

    player.x = data.x;
    player.y = data.y;
    player.angle = data.angle;
    player.hp = data.hp;
    player.weapon = data.weapon;
    player.kills = data.kills;
    player.alive = data.alive;

    socket.to(currentRoom).emit('remotePlayerUpdate', {
      id: playerId,
      x: data.x, y: data.y,
      angle: data.angle,
      hp: data.hp,
      weapon: data.weapon,
      kills: data.kills,
      alive: data.alive,
      timestamp: Date.now()
    });
  });

  socket.on('playerShoot', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('remotePlayerShoot', {
      id: playerId,
      weapon: data.weapon,
      x: data.x, y: data.y,
      angle: data.angle
    });
  });

  socket.on('enemyKilled', ({ enemyId }) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    const enemy = room.enemies.find(e => e.id === enemyId);
    if (enemy) enemy.active = false;
    room.killCount++;

    if (room.killCount % 50 === 0 && !room.bossActive) {
      room.bossLevel++;
      room.bossActive = true;
      const bossIdx = Math.min(room.bossLevel - 1, 9);
      io.to(currentRoom).emit('bossSpawn', { bossIndex: bossIdx, difficulty: room.difficulty });
    }

    io.to(currentRoom).emit('enemyDied', { enemyId });
  });

  socket.on('bossKilled', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.bossActive = false;
    room.difficulty += 0.5;
    if (room.bossLevel >= 10) {
      io.to(currentRoom).emit('endlessMode');
    }
    io.to(currentRoom).emit('bossDefeated', { bossLevel: room.bossLevel });
  });

  socket.on('chatMessage', (msg) => {
    if (!currentRoom) return;
    io.to(currentRoom).emit('chatMessage', { id: playerId, msg });
  });

  socket.on('disconnect', () => {
    if (currentRoom) {
      const room = rooms.get(currentRoom);
      if (room) {
        room.players.delete(playerId);
        io.to(currentRoom).emit('playerLeft', { id: playerId });
        if (room.players.size === 0) {
          rooms.delete(currentRoom);
        }
      }
    }
  });
});

setInterval(() => {
  for (const room of rooms.values()) {
    updateRoom(room);
  }
}, 50);

server.listen(PORT, () => {
  console.log(`[Cosmo Arena] Server running on http://localhost:${PORT}`);
});
