#!/usr/bin/env node
/**
 * FIRELINE online server — zero dependencies.
 * Node http + SSE (server-sent events) for server->client, POST for client->server.
 *
 *   node server.js [port]
 *
 * Files: accounts.json (created on first run), served page from same folder.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");

const PORT = Number(process.env.PORT || process.argv[2] || 8137);
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || ROOT;
const DB = path.join(DATA_DIR, "accounts.json");

/* ---------- storage ---------- */
let accounts = {};           // name -> { salt, hash, skin, wins, losses }
if (fs.existsSync(DB)) {
  try { accounts = JSON.parse(fs.readFileSync(DB, "utf8")); } catch { accounts = {}; }
}
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
    fs.writeFile(DB, JSON.stringify(accounts, null, 2), () => {});
  }, 200);
}

const hash = (pass, salt) => crypto.scryptSync(pass, salt, 32).toString("hex");

/* ---------- live state ---------- */
const tokens = new Map();       // token -> name
const streams = new Map();      // name -> res (SSE)
const rooms = new Map();        // roomId -> { host, guest, hostSse, guestSse }
const socketFor = name => streams.get(name);
const isOnline = name => streams.has(name);

function send(name, obj) {
  const res = streams.get(name);
  if (!res) return;
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}
function roster() {
  return {
    type: "roster",
    players: Object.keys(accounts).map(n => ({
      name: n,
      skin: accounts[n].skin || 0,
      wins: accounts[n].wins || 0,
      losses: accounts[n].losses || 0,
      online: isOnline(n),
    })),
  };
}
function broadcastRoster() {
  for (const name of streams.keys()) send(name, roster());
}

/* ---------- http helpers ---------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  });
  res.end(body);
}
function readBody(req, cb) {
  let raw = "";
  req.on("data", c => { raw += c; if (raw.length > 1e6) req.destroy(); });
  req.on("end", () => {
    try { cb(JSON.parse(raw || "{}")); } catch { cb(null); }
  });
}
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/* ---------- routes ---------- */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;

  if (req.method === "POST" && p === "/api/register") {
    return readBody(req, b => {
      const name = (b?.name || "").trim();
      const pass = b?.pass || "";
      if (!/^[\w\u4e00-\u9fa5-]{2,12}$/.test(name)) return json(res, 400, { error: "名字需 2–12 字，可用中英文数字下划线" });
      if (pass.length < 3) return json(res, 400, { error: "密码至少 3 位" });
      if (accounts[name]) return json(res, 409, { error: "这个名字已经被注册" });
      const salt = crypto.randomBytes(8).toString("hex");
      accounts[name] = { salt, hash: hash(pass, salt), skin: Number(b.skin) || 0, wins: 0, losses: 0 };
      persist();
      const token = crypto.randomBytes(16).toString("hex");
      tokens.set(token, name);
      json(res, 200, { token, name, skin: accounts[name].skin });
    });
  }

  if (req.method === "POST" && p === "/api/login") {
    return readBody(req, b => {
      const name = (b?.name || "").trim();
      const pass = b?.pass || "";
      const acc = accounts[name];
      if (!acc || acc.hash !== hash(pass, acc.salt)) return json(res, 401, { error: "名字或密码不对" });
      const token = crypto.randomBytes(16).toString("hex");
      tokens.set(token, name);
      json(res, 200, { token, name, skin: acc.skin || 0, wins: acc.wins || 0, losses: acc.losses || 0 });
    });
  }

  if (req.method === "POST" && p === "/api/profile") {
    return readBody(req, b => {
      const name = tokens.get(b?.token);
      if (!name) return json(res, 401, { error: "未登录" });
      if (typeof b.skin === "number" && b.skin >= 0 && b.skin <= 9) accounts[name].skin = b.skin;
      persist();
      broadcastRoster();
      json(res, 200, { ok: true, skin: accounts[name].skin });
    });
  }

  if (req.method === "GET" && p === "/api/stream") {
    const token = url.searchParams.get("token");
    const name = tokens.get(token);
    if (!name) { res.writeHead(401); return res.end(); }

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    const old = streams.get(name);
    if (old) { try { old.end(); } catch {} }
    streams.set(name, res);

    send(name, { type: "hello", name, skin: accounts[name].skin || 0, wins: accounts[name].wins || 0, losses: accounts[name].losses || 0 });
    broadcastRoster();

    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 15000);
    req.on("close", () => {
      clearInterval(ping);
      if (streams.get(name) === res) {
        streams.delete(name);
        broadcastRoster();
        for (const [id, room] of rooms) {
          if (room.host === name || room.guest === name) {
            const other = room.host === name ? room.guest : room.host;
            send(other, { type: "opponent_left" });
            rooms.delete(id);
          }
        }
      }
    });
    return;
  }

  if (req.method === "POST" && p === "/api/msg") {
    return readBody(req, b => {
      const name = tokens.get(b?.token);
      if (!name) return json(res, 401, { error: "未登录" });
      const t = b.type;

      if (t === "challenge") {
        const target = (b.to || "").trim();
        if (!accounts[target]) return json(res, 404, { error: "没有这个玩家" });
        if (target === name) return json(res, 400, { error: "不能挑战自己" });
        if (!isOnline(target)) return json(res, 409, { error: "对方不在线" });
        send(target, { type: "challenge", from: name, fromSkin: accounts[name].skin || 0 });
        return json(res, 200, { ok: true });
      }

      if (t === "challenge_reply") {
        const to = b.to;
        if (!accounts[to]) return json(res, 404, {});
        if (!b.accept) { send(to, { type: "challenge_declined", by: name }); return json(res, 200, { ok: true }); }
        const roomId = crypto.randomBytes(4).toString("hex");
        rooms.set(roomId, { host: to, guest: name });
        send(to, { type: "match_start", room: roomId, role: "host", opponent: { name, skin: accounts[name].skin || 0 } });
        send(name, { type: "match_start", room: roomId, role: "guest", opponent: { name: to, skin: accounts[to].skin || 0 } });
        return json(res, 200, { ok: true, room: roomId });
      }

      if (t === "game") {
        const room = rooms.get(b.room);
        if (!room) return json(res, 410, { error: "房间已关闭" });
        const other = room.host === name ? room.guest : room.host;
        send(other, { type: "game", payload: b.payload });
        return json(res, 200, { ok: true });
      }

      if (t === "result") {
        const room = rooms.get(b.room);
        if (!room) return json(res, 200, {});
        const loser = b.winner === room.host ? room.guest : room.host;
        const winner = b.winner;
        if (accounts[winner]) accounts[winner].wins = (accounts[winner].wins || 0) + 1;
        if (accounts[loser]) accounts[loser].losses = (accounts[loser].losses || 0) + 1;
        persist();
        rooms.delete(b.room);
        broadcastRoster();
        return json(res, 200, { ok: true });
      }

      if (t === "leave") {
        const room = rooms.get(b.room);
        if (room) {
          const other = room.host === name ? room.guest : room.host;
          send(other, { type: "opponent_left" });
          rooms.delete(b.room);
        }
        return json(res, 200, { ok: true });
      }

      return json(res, 400, { error: "未知消息" });
    });
  }

  /* ---------- static ---------- */
  let file = p === "/" ? "/fireline-online.html" : p;
  file = path.normalize(file).replace(/^(\.\.[\/\\])+/, "");
  const full = path.join(ROOT, file);
  if (!full.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("404"); }
    const type = MIME[path.extname(full)] || "application/octet-stream";
    const gz = (req.headers["accept-encoding"] || "").includes("gzip") && data.length > 512;
    if (gz){
      const out = zlib.gzipSync(data);
      res.writeHead(200, { "content-type": type, "content-encoding": "gzip", "cache-control": "no-store" });
      res.end(out);
    } else {
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      res.end(data);
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const nets = require("os").networkInterfaces();
  const ips = [];
  for (const k of Object.keys(nets)) {
    for (const n of nets[k] || []) if (n.family === "IPv4" && !n.internal) ips.push(n.address);
  }
  console.log(`FIRELINE server on http://127.0.0.1:${PORT}`);
  for (const ip of ips) console.log(`  LAN: http://${ip}:${PORT}`);
  console.log(`  accounts: ${Object.keys(accounts).length}`);
});
