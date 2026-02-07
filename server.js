const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// Game constants
const MAP_W = 1200;
const MAP_H = 800;
const TANK_SIZE = 30;
const BULLET_SPEED = 8;
const BULLET_RADIUS = 4;
const TANK_SPEED = 3;
const TURN_SPEED = 0.05;
const SHOOT_COOLDOWN = 300;
const MAX_HP = 5;
const POWERUP_INTERVAL = 8000;
const POWERUP_DURATION = 6000;

// Generate random walls for the arena
function generateWalls() {
  const walls = [];
  const count = 12 + Math.floor(Math.random() * 6);
  for (let i = 0; i < count; i++) {
    const horizontal = Math.random() > 0.5;
    const w = horizontal ? 80 + Math.random() * 120 : 20;
    const h = horizontal ? 20 : 80 + Math.random() * 120;
    walls.push({
      x: 100 + Math.random() * (MAP_W - 200),
      y: 100 + Math.random() * (MAP_H - 200),
      w, h
    });
  }
  return walls;
}

// Game rooms
const rooms = {};

function createRoom(id) {
  return {
    id,
    players: {},
    bullets: [],
    explosions: [],
    powerups: [],
    walls: generateWalls(),
    scores: {},
    lastPowerup: Date.now(),
    state: 'waiting' // waiting, playing, finished
  };
}

function spawnPos(playerNum) {
  if (playerNum === 1) return { x: 100, y: MAP_H / 2, angle: 0 };
  return { x: MAP_W - 100, y: MAP_H / 2, angle: Math.PI };
}

function createPlayer(id, num, name) {
  const pos = spawnPos(num);
  return {
    id,
    num,
    name: name || `Player ${num}`,
    x: pos.x,
    y: pos.y,
    angle: pos.angle,
    turretAngle: pos.angle,
    hp: MAX_HP,
    maxHp: MAX_HP,
    speed: TANK_SPEED,
    alive: true,
    lastShot: 0,
    keys: {},
    powerup: null,
    powerupEnd: 0,
    kills: 0,
    deaths: 0
  };
}

function respawnPlayer(player) {
  const pos = spawnPos(player.num);
  player.x = pos.x;
  player.y = pos.y;
  player.angle = pos.angle;
  player.turretAngle = pos.angle;
  player.hp = MAX_HP;
  player.maxHp = MAX_HP;
  player.speed = TANK_SPEED;
  player.alive = true;
  player.powerup = null;
  player.powerupEnd = 0;
}

function rectCollide(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function circleRectCollide(cx, cy, cr, rx, ry, rw, rh) {
  const closestX = Math.max(rx, Math.min(cx, rx + rw));
  const closestY = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - closestX;
  const dy = cy - closestY;
  return (dx * dx + dy * dy) < (cr * cr);
}

function tankHitsWall(x, y, walls) {
  const half = TANK_SIZE / 2;
  for (const w of walls) {
    if (rectCollide(x - half, y - half, TANK_SIZE, TANK_SIZE, w.x, w.y, w.w, w.h)) {
      return true;
    }
  }
  return false;
}

const POWERUP_TYPES = ['rapid', 'shield', 'speed', 'triple'];

function spawnPowerup(room) {
  let x, y, tries = 0;
  do {
    x = 80 + Math.random() * (MAP_W - 160);
    y = 80 + Math.random() * (MAP_H - 160);
    tries++;
  } while (tankHitsWall(x, y, room.walls) && tries < 20);

  room.powerups.push({
    x, y,
    type: POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)],
    id: Math.random().toString(36).slice(2)
  });
}

function updateGame(room) {
  const now = Date.now();
  const players = Object.values(room.players);

  // Spawn powerups
  if (now - room.lastPowerup > POWERUP_INTERVAL && room.powerups.length < 3) {
    spawnPowerup(room);
    room.lastPowerup = now;
  }

  // Update players
  for (const p of players) {
    if (!p.alive) continue;

    // Expire powerups
    if (p.powerup && now > p.powerupEnd) {
      if (p.powerup === 'speed') p.speed = TANK_SPEED;
      if (p.powerup === 'shield') p.maxHp = MAX_HP;
      p.powerup = null;
    }

    // Movement
    let moved = false;
    const speed = p.speed;
    if (p.keys.up) {
      const nx = p.x + Math.cos(p.angle) * speed;
      const ny = p.y + Math.sin(p.angle) * speed;
      if (nx > TANK_SIZE / 2 && nx < MAP_W - TANK_SIZE / 2 &&
          ny > TANK_SIZE / 2 && ny < MAP_H - TANK_SIZE / 2 &&
          !tankHitsWall(nx, ny, room.walls)) {
        p.x = nx;
        p.y = ny;
        moved = true;
      }
    }
    if (p.keys.down) {
      const nx = p.x - Math.cos(p.angle) * speed * 0.6;
      const ny = p.y - Math.sin(p.angle) * speed * 0.6;
      if (nx > TANK_SIZE / 2 && nx < MAP_W - TANK_SIZE / 2 &&
          ny > TANK_SIZE / 2 && ny < MAP_H - TANK_SIZE / 2 &&
          !tankHitsWall(nx, ny, room.walls)) {
        p.x = nx;
        p.y = ny;
        moved = true;
      }
    }
    if (p.keys.left) p.angle -= TURN_SPEED;
    if (p.keys.right) p.angle += TURN_SPEED;

    // Turret follows mouse angle sent from client
    // (turretAngle is set directly from client input)

    // Shooting
    if (p.keys.shoot) {
      const cooldown = p.powerup === 'rapid' ? SHOOT_COOLDOWN / 3 : SHOOT_COOLDOWN;
      if (now - p.lastShot > cooldown) {
        p.lastShot = now;
        const bx = p.x + Math.cos(p.turretAngle) * (TANK_SIZE / 2 + 5);
        const by = p.y + Math.sin(p.turretAngle) * (TANK_SIZE / 2 + 5);

        if (p.powerup === 'triple') {
          for (let spread = -0.15; spread <= 0.15; spread += 0.15) {
            room.bullets.push({
              x: bx, y: by,
              vx: Math.cos(p.turretAngle + spread) * BULLET_SPEED,
              vy: Math.sin(p.turretAngle + spread) * BULLET_SPEED,
              owner: p.id,
              ownerNum: p.num
            });
          }
        } else {
          room.bullets.push({
            x: bx, y: by,
            vx: Math.cos(p.turretAngle) * BULLET_SPEED,
            vy: Math.sin(p.turretAngle) * BULLET_SPEED,
            owner: p.id,
            ownerNum: p.num
          });
        }
      }
    }

    // Pickup powerups
    for (let i = room.powerups.length - 1; i >= 0; i--) {
      const pu = room.powerups[i];
      const dx = p.x - pu.x;
      const dy = p.y - pu.y;
      if (dx * dx + dy * dy < (TANK_SIZE / 2 + 15) * (TANK_SIZE / 2 + 15)) {
        p.powerup = pu.type;
        p.powerupEnd = now + POWERUP_DURATION;
        if (pu.type === 'speed') p.speed = TANK_SPEED * 1.8;
        if (pu.type === 'shield') { p.maxHp = MAX_HP + 3; p.hp = Math.min(p.hp + 3, p.maxHp); }
        room.powerups.splice(i, 1);
      }
    }
  }

  // Update bullets
  for (let i = room.bullets.length - 1; i >= 0; i--) {
    const b = room.bullets[i];
    b.x += b.vx;
    b.y += b.vy;

    // Out of bounds
    if (b.x < 0 || b.x > MAP_W || b.y < 0 || b.y > MAP_H) {
      room.bullets.splice(i, 1);
      continue;
    }

    // Wall collision
    let hitWall = false;
    for (const w of room.walls) {
      if (circleRectCollide(b.x, b.y, BULLET_RADIUS, w.x, w.y, w.w, w.h)) {
        hitWall = true;
        break;
      }
    }
    if (hitWall) {
      room.explosions.push({ x: b.x, y: b.y, t: now, size: 'small' });
      room.bullets.splice(i, 1);
      continue;
    }

    // Player collision
    let hitPlayer = false;
    for (const p of players) {
      if (!p.alive || p.id === b.owner) continue;
      const dx = p.x - b.x;
      const dy = p.y - b.y;
      if (dx * dx + dy * dy < (TANK_SIZE / 2 + BULLET_RADIUS) * (TANK_SIZE / 2 + BULLET_RADIUS)) {
        p.hp--;
        room.explosions.push({ x: b.x, y: b.y, t: now, size: 'small' });
        if (p.hp <= 0) {
          p.alive = false;
          p.deaths++;
          room.explosions.push({ x: p.x, y: p.y, t: now, size: 'big' });
          // Credit the killer
          const killer = room.players[b.owner];
          if (killer) killer.kills++;
          // Respawn after 2 seconds
          setTimeout(() => {
            if (room.players[p.id]) {
              respawnPlayer(p);
            }
          }, 2000);
        }
        room.bullets.splice(i, 1);
        hitPlayer = true;
        break;
      }
    }
  }

  // Clean old explosions
  room.explosions = room.explosions.filter(e => now - e.t < 500);
}

// Socket handling
io.on('connection', (socket) => {
  let currentRoom = null;
  let playerName = 'Unknown';

  socket.on('join', (data) => {
    playerName = (data.name || 'Player').slice(0, 16);
    const roomId = data.room || 'default';

    if (!rooms[roomId]) {
      rooms[roomId] = createRoom(roomId);
    }

    const room = rooms[roomId];
    const playerCount = Object.keys(room.players).length;

    if (playerCount >= 2) {
      socket.emit('full', { message: 'Room is full! Try another room name.' });
      return;
    }

    const num = playerCount === 0 ? 1 : (room.players[Object.keys(room.players)[0]].num === 1 ? 2 : 1);
    room.players[socket.id] = createPlayer(socket.id, num, playerName);
    currentRoom = roomId;
    socket.join(roomId);

    socket.emit('joined', {
      playerId: socket.id,
      playerNum: num,
      map: { w: MAP_W, h: MAP_H, walls: room.walls }
    });

    if (Object.keys(room.players).length === 2) {
      room.state = 'playing';
      io.to(roomId).emit('start', {
        players: Object.values(room.players).map(p => ({ id: p.id, num: p.num, name: p.name }))
      });
    } else {
      socket.emit('waiting', { message: 'Waiting for opponent... Share the room name!' });
    }
  });

  socket.on('input', (data) => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const player = rooms[currentRoom].players[socket.id];
    if (!player) return;
    if (data.keys) player.keys = data.keys;
    if (data.turretAngle !== undefined) player.turretAngle = data.turretAngle;
  });

  socket.on('disconnect', () => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    delete room.players[socket.id];

    if (Object.keys(room.players).length === 0) {
      delete rooms[currentRoom];
    } else {
      io.to(currentRoom).emit('opponent_left', { message: 'Your opponent disconnected!' });
      room.state = 'waiting';
    }
  });
});

// Game loop at 60fps
setInterval(() => {
  for (const roomId in rooms) {
    const room = rooms[roomId];
    if (room.state !== 'playing') continue;
    updateGame(room);

    const state = {
      players: Object.values(room.players).map(p => ({
        id: p.id, num: p.num, name: p.name,
        x: p.x, y: p.y, angle: p.angle, turretAngle: p.turretAngle,
        hp: p.hp, maxHp: p.maxHp, alive: p.alive,
        powerup: p.powerup, kills: p.kills, deaths: p.deaths
      })),
      bullets: room.bullets.map(b => ({ x: b.x, y: b.y, ownerNum: b.ownerNum })),
      explosions: room.explosions.map(e => ({ x: e.x, y: e.y, size: e.size, age: Date.now() - e.t })),
      powerups: room.powerups.map(pu => ({ x: pu.x, y: pu.y, type: pu.type }))
    };

    io.to(roomId).emit('state', state);
  }
}, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Tank Battle running on http://localhost:${PORT}`);
});
