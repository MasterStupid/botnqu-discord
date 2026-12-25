'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PermissionFlagsBits, ChannelType } = require('discord.js');

const DATA_FILE = path.join(__dirname, 'data.json');
if (fs.existsSync(DATA_FILE)) fs.unlinkSync(DATA_FILE);
if (fs.existsSync(DATA_FILE + '.bak')) fs.unlinkSync(DATA_FILE + '.bak');

const {
  handleDiscordMessage,
  handleSlashCommand,
  handleButtonInteraction,
  buildSlashCommands,
} = require('./bot');
const {
  onGuildMemberAdd,
  onGuildMemberRemove,
  onMessageDelete,
} = require('./lib/discord_mod');
const { db, getUser } = require('./lib/store');

// ── Helper tạo Mock Discord Guild / Channel / Member / Message ──
function makeCollection(arr) {
  const map = new Map(arr.map((x) => [x.id, x]));
  map.filter = (fn) => makeCollection([...map.values()].filter(fn));
  return map;
}

const sentLog = [];
const modLogLog = [];
const welcomeLog = [];

function makeChannel(id, name, logArr = sentLog, parentId = 'cat1') {
  return {
    id,
    name,
    type: ChannelType.GuildText,
    parentId,
    rateLimit: 0,
    locked: false,
    sendTyping: async () => {},
    send: async (payload) => {
      const normalized = typeof payload === 'string' ? { content: payload } : payload;
      const entry = { channelId: id, edits: [], ...normalized };
      logArr.push(entry);
      return {
        ...entry,
        edit: async (next) => { entry.edits.push(next); return entry; },
        delete: async () => {},
      };
    },
    bulkDelete: async (n) => ({ size: n }),
    setRateLimitPerUser: async (s) => { ch.rateLimit = s; },
    permissionOverwrites: { edit: async () => {} },
    messages: {
      fetch: async () => makeCollection([
        { id: 'm1', createdTimestamp: Date.now() - 2000, author: { tag: 'Alice#0001' }, content: 'Cần hỗ trợ' },
        { id: 'm2', createdTimestamp: Date.now(), author: { tag: 'Mod#0002' }, content: 'Đã xử lý xong!' },
      ]),
    },
    delete: async () => { logArr.push({ channelId: id, deleted: true }); },
  };
}

const chGeneral = makeChannel('700000000000000001', 'general', sentLog);
const chBot = makeChannel('700000000000000002', 'bot-spam', sentLog);
const chWelcome = makeChannel('700000000000000003', 'welcome', welcomeLog);
const chModLog = makeChannel('700000000000000004', 'mod-log', modLogLog);
const ch = chGeneral;

const roleMember = { id: '111111111111111111', name: 'Member' };
const roleGamer = { id: '222222222222222222', name: 'Gamer' };
const roleEveryone = { id: '999999999999999999', name: '@everyone' };

function makeMember(id, username, { admin = false, roles = [] } = {}) {
  const roleSet = new Set(roles.map((r) => r.id));
  const perms = new Set(admin ? [PermissionFlagsBits.Administrator] : []);
  return {
    id,
    displayName: username,
    joinedTimestamp: Date.now() - 86400 * 1000,
    kickable: !admin,
    bannable: !admin,
    moderatable: !admin,
    kicked: false,
    timeoutMs: null,
    user: {
      id,
      username,
      tag: `${username}#0001`,
      bot: false,
      createdTimestamp: Date.now() - 100 * 86400 * 1000,
      displayAvatarURL: () => `https://cdn.discordapp.com/avatars/${id}/sample.png`,
    },
    permissions: { has: (p) => perms.has(p) },
    roles: {
      cache: makeCollection(roles),
      add: async (r) => { roleSet.add(r.id); },
      remove: async (r) => { roleSet.delete(r.id); },
      _set: roleSet,
    },
    kick: async () => { mems.get(id).kicked = true; },
    timeout: async (ms) => { mems.get(id).timeoutMs = ms; },
  };
}

const adminMember = makeMember('100000000000000001', 'Alice', { admin: true, roles: [roleMember] });
const bobMember = makeMember('100000000000000002', 'Bob', { admin: false, roles: [roleMember] });
const newMember = makeMember('100000000000000003', 'Newbie', { admin: false, roles: [] });
const mems = makeCollection([adminMember, bobMember, newMember]);

const createdChannels = [];
const guild = {
  id: '888888888888888888',
  name: 'MasterStupid Server',
  ownerId: adminMember.id,
  memberCount: 42,
  premiumTier: 1,
  premiumSubscriptionCount: 3,
  createdTimestamp: Date.now() - 365 * 86400 * 1000,
  iconURL: () => 'https://cdn.discordapp.com/icons/888/icon.png',
  channels: {
    cache: makeCollection([chGeneral, chBot, chWelcome, chModLog]),
    fetch: async (id) => [chGeneral, chBot, chWelcome, chModLog].find((c) => c.id === id) || null,
    create: async ({ name }) => {
      const tc = makeChannel(`ch_t_${createdChannels.length + 1}`, name, sentLog);
      createdChannels.push(tc);
      return tc;
    },
  },
  roles: {
    everyone: roleEveryone,
    cache: makeCollection([roleEveryone, roleMember, roleGamer]),
  },
  members: {
    cache: mems,
    fetch: async (id) => mems.get(id) || null,
    ban: async (id) => { guild._banned.push(id); },
    unban: async (id) => { guild._unbanned.push(id); },
  },
  _banned: [],
  _unbanned: [],
};
adminMember.guild = guild;
bobMember.guild = guild;
newMember.guild = guild;

const BOT_ID = '900000000000000000';
const testOpts = {
  botId: BOT_ID,
  delayOverrideMs: 0,
  httpReq: async () => ({ ok: true, status: 200, headers: {}, data: {}, raw: '' }),
};

function embedText(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.content) parts.push(entry.content);
  const allEmbeds = [
    ...(entry.embeds || []),
    ...((entry.edits || []).flatMap((e) => e.embeds || [])),
  ];
  for (const em of allEmbeds) {
    const j = typeof em.toJSON === 'function' ? em.toJSON() : em;
    if (j.title) parts.push(j.title);
    if (j.description) parts.push(j.description);
    if (Array.isArray(j.fields)) {
      for (const f of j.fields) parts.push(`${f.name}: ${f.value}`);
    }
    if (j.image?.url) parts.push(`[IMAGE] ${j.image.url}`);
  }
  return parts.join('\n');
}

async function sendMsg(content, { member = adminMember, channel = chGeneral, isDm = false, mentions = [] } = {}) {
  const before = sentLog.length;
  const msg = {
    content,
    author: member.user,
    member: isDm ? null : member,
    guild: isDm ? null : guild,
    channel,
    client: { user: { id: BOT_ID } },
    mentions: { users: makeCollection(mentions.map((m) => m.user)) },
    reply: async (payload) => {
      const entry = { channelId: channel.id, edits: [], ...payload };
      sentLog.push(entry);
      return {
        ...entry,
        edit: async (next) => { entry.edits.push(next); return entry; },
      };
    },
  };
  await handleDiscordMessage(msg, testOpts);
  return sentLog.slice(before);
}

(async () => {
  // 1. Validate all 39 Slash Command builders serialize cleanly for Discord REST API
  const slashDefs = buildSlashCommands();
  assert.ok(slashDefs.length >= 35, `expected >= 35 slash commands, got ${slashDefs.length}`);
  for (const s of slashDefs) {
    const json = s.toJSON();
    assert.ok(json.name && json.description, 'slash command must have name & description');
  }
  console.log(`✓ Validated ${slashDefs.length} Discord Slash Commands`);

  // 2. Normal chat in #general without prefix must NOT trigger bot
  const quiet = await sendMsg('hello mọi người hôm nay đi ăn gì', { channel: chGeneral });
  assert.strictEqual(quiet.length, 0, 'normal chat in #general must not trigger bot');

  // 3. Prefix commands (!menu, !tat, !daily, !cf all animated in-place edit, !s 50, !bj with buttons)
  const menuRes = await sendMsg('!menu');
  assert.match(embedText(menuRes[0]), /DISCORD SUPER BOT/);
  const tatRes = await sendMsg('!tat');
  assert.match(embedText(tatRes[0]), /BẢNG VIẾT TẮT NHANH/);
  const dailyRes = await sendMsg('!daily');
  assert.match(embedText(dailyRes[0]), /ĐIỂM DANH HÀNG NGÀY/);

  const u1 = getUser(adminMember.id, 'Alice');
  const u2 = getUser(bobMember.id, 'Bob');
  u1.coins = 50000;
  u2.coins = 50000;

  // 2-step in-place Embed edit for !cf & !s
  const cfRes = await sendMsg('!cf 500');
  assert.strictEqual(cfRes.length, 1, 'cf should send 1 message and edit it in place');
  assert.strictEqual(cfRes[0].edits.length, 1, 'cf should edit the embed after delay');
  assert.match(embedText(cfRes[0]), /tung đồng xu.*(THẮNG|THUA)/s);

  const slotRes = await sendMsg('!s 500');
  assert.strictEqual(slotRes[0].edits.length, 1, 'slot should edit embed after delay');
  assert.match(embedText(slotRes[0]), /quay hũ.*KẾT QUẢ QUAY HŨ/is);

  // Blackjack interactive Discord Buttons!
  const bjRes = await sendMsg('!bj 100');
  if (db.blackjack[u1.id]) {
    assert.ok(bjRes[0].components && bjRes[0].components.length === 1, 'Blackjack should attach interactive buttons');
    const btnReplies = [];
    await handleButtonInteraction({
      customId: `game:stand:${u1.id}`,
      user: adminMember.user,
      member: adminMember,
      guild,
      channel: chGeneral,
      client: { user: { id: BOT_ID } },
      deferReply: async () => {},
      editReply: async (p) => { btnReplies.push(p); return p; },
      followUp: async (p) => { btnReplies.push(p); return p; },
    }, testOpts);
    assert.match(embedText(btnReplies[0]), /KẾT QUẢ/);
  }

  // 4. BotChannel (zero-prefix channel) + Gems, Weapons, Special Pets, Battle PvP buttons, AutoHunt, Pray, Avatar
  const bcRes = await sendMsg('!botchannel on', { channel: chBot });
  assert.match(embedText(bcRes[0]), /Đã \*\*BẬT\*\* chế độ gõ lệnh không cần prefix/);

  // Bare commands work directly in #bot-spam!
  u1.inv.hg1 = 3;
  assert.match(embedText((await sendMsg('gm', { channel: chBot }))[0]), /BẢNG NGỌC/);
  assert.match(embedText((await sendMsg('fs hg1', { channel: chBot }))[0]), /GHÉP NGỌC THÀNH CÔNG/);
  assert.match(embedText((await sendMsg('buy wc 2', { channel: chBot }))[0]), /Đã mua 2× 🧰 Hòm Trang Bị/);
  assert.match(embedText((await sendMsg('wc all', { channel: chBot }))[0]), /Đã mở 2× 🧰 Hòm Trang Bị/);
  u1.zoo.thanhlong = 2;
  u2.zoo.rong = 1;
  assert.match(embedText((await sendMsg('eq a', { channel: chBot }))[0]), /TỰ ĐỘNG LẮP TRANG BỊ/);
  assert.match(embedText((await sendMsg('pr', { channel: chBot }))[0]), /\+3 điểm Pray/);
  assert.match(embedText((await sendMsg('ah 500', { channel: chBot }))[0]), /KHỞI ĐỘNG MÁY SĂN THÚ TỰ ĐỘNG/);
  assert.match(embedText((await sendMsg('av', { channel: chBot }))[0]), /\[IMAGE\] https:\/\/api\.dicebear\.com/);

  // PvP battle wager + interactive Accept button
  const pvpChal = await sendMsg(`battle <@${bobMember.id}> 5k`, { channel: chBot, mentions: [bobMember] });
  assert.match(embedText(pvpChal[0]), /THÁCH ĐẤU PVP/);
  assert.ok(pvpChal[0].components && pvpChal[0].components.length === 1, 'PvP wager should attach Accept/Reject buttons');
  const pvpBtnLog = [];
  await handleButtonInteraction({
    customId: `pvp:accept:${bobMember.id}`,
    user: bobMember.user,
    member: bobMember,
    guild,
    channel: chBot,
    client: { user: { id: BOT_ID } },
    deferReply: async () => {},
    editReply: async (p) => { const e = { edits: [], ...p }; pvpBtnLog.push(e); return { ...e, edit: async (n) => e.edits.push(n) }; },
    followUp: async (p) => { pvpBtnLog.push(p); return p; },
  }, testOpts);
  assert.match(embedText(pvpBtnLog[0]), /KẾT QUẢ PVP/);

  // 5. Word Chain & Counting passive channel play
  assert.match(embedText((await sendMsg('!noitu', { channel: chGeneral }))[0]), /BẮT ĐẦU TRÒ CHƠI NỐI TỪ/);
  const syl = db.wordChains[chGeneral.id].nextSyllable;
  assert.match(embedText((await sendMsg(`${syl} đẹp`, { channel: chGeneral }))[0]), /Bot nối:|Bot đã BÍ TỪ/);
  await sendMsg('!noitu stop', { channel: chGeneral });

  assert.match(embedText((await sendMsg('!dem start', { channel: chGeneral }))[0]), /ĐẾM TỪ 1 ĐẾN VÔ CỰC/);
  assert.match(embedText((await sendMsg('1', { channel: chGeneral }))[0]), /\*\*1\*\* — chuẩn xác/);
  assert.match(embedText((await sendMsg('1+1', { member: bobMember, channel: chGeneral }))[0]), /\*\*2\*\* — chuẩn xác/);
  await sendMsg('!dem stop', { channel: chGeneral });

  // 6. Admin economy (ADMIN_USER_IDS)
  process.env.ADMIN_USER_IDS = adminMember.id;
  assert.match(embedText((await sendMsg('!money give @p 1b'))[0]), /1,000,000,000 xu/);
  assert.match(embedText((await sendMsg('!money give @p 1b', { member: bobMember }))[0]), /chỉ dành cho chủ bot/);

  // 7. Full Server Management & Moderation suite!
  assert.match(embedText((await sendMsg('!serverinfo'))[0]), /MasterStupid Server/);
  assert.match(embedText((await sendMsg(`!userinfo <@${bobMember.id}>`))[0]), /Bob/);
  assert.match(embedText((await sendMsg(`!modlog set <#${chModLog.id}>`))[0]), /Nhật ký Server/);
  assert.match(embedText((await sendMsg(`!welcome set <#${chWelcome.id}>`))[0]), /CHÀO MỪNG/);
  assert.match(embedText((await sendMsg(`!autorole set <@&${roleMember.id}>`))[0]), /Auto-Role/);

  // Simulate new member joining -> AutoRole + Welcome Embed + ModLog!
  await onGuildMemberAdd(newMember);
  assert.ok(newMember.roles._set.has(roleMember.id), 'Newbie must automatically receive AutoRole');
  assert.ok(welcomeLog.length >= 1 && embedText(welcomeLog[0]).includes(newMember.id), 'Welcome Embed must be sent');
  assert.ok(modLogLog.length >= 1, 'ModLog must record member join');

  // Role Panel + clicking Role Toggle button
  const rpRes = await sendMsg(`!rolepanel Chọn sở thích | <@&${roleGamer.id}>`);
  assert.match(embedText(rpRes[rpRes.length - 1]), /bảng chọn Role/);
  const roleReplies = [];
  await handleButtonInteraction({
    customId: `role_toggle:${roleGamer.id}`,
    user: bobMember.user,
    member: bobMember,
    guild,
    reply: async (p) => roleReplies.push(p),
  }, testOpts);
  assert.match(roleReplies[0].content, /Đã nhận Role/);
  assert.ok(bobMember.roles._set.has(roleGamer.id));

  // Ticket Setup + Open + Close + Transcript
  await sendMsg('!ticket setup Hỗ Trợ VIP');
  const ticketReplies = [];
  await handleButtonInteraction({
    customId: 'ticket_open',
    user: bobMember.user,
    member: bobMember,
    guild,
    client: { user: { id: BOT_ID } },
    reply: async (p) => ticketReplies.push(p),
  }, testOpts);
  assert.match(ticketReplies[0].content, /Đã tạo kênh hỗ trợ riêng/);
  assert.strictEqual(createdChannels.length, 1);

  const trReplies = [];
  await handleButtonInteraction({
    customId: 'ticket_transcript',
    user: adminMember.user,
    member: adminMember,
    guild,
    channel: createdChannels[0],
    deferReply: async () => {},
    editReply: async (p) => trReplies.push(p),
  }, testOpts);
  assert.ok(trReplies[0].files && trReplies[0].files.length === 1, 'Transcript must attach .txt file');

  // Kick, Ban, Unban, Mute, Unmute, Warn, Clear, Slowmode, Lock/Unlock, MessageDelete Log
  assert.match(embedText((await sendMsg(`!warn <@${bobMember.id}> Spam kênh`))[0]), /CẢNH CÁO THÀNH VIÊN/);
  assert.match(embedText((await sendMsg(`!warnings <@${bobMember.id}>`))[0]), /Spam kênh/);
  assert.match(embedText((await sendMsg(`!clearwarn <@${bobMember.id}>`))[0]), /xóa sạch lịch sử cảnh cáo/);
  assert.match(embedText((await sendMsg(`!mute <@${bobMember.id}> 10m Ồn ào`))[0]), /MUTE \(TIMEOUT\)/);
  assert.strictEqual(bobMember.timeoutMs, 600000);
  assert.match(embedText((await sendMsg(`!unmute <@${bobMember.id}>`))[0]), /Đã gỡ mute/);
  assert.match(embedText((await sendMsg(`!kick <@${bobMember.id}> Test kick`))[0]), /ĐÃ KICK/);
  assert.strictEqual(bobMember.kicked, true);
  assert.match(embedText((await sendMsg(`!ban <@${bobMember.id}> Test ban`))[0]), /ĐÃ BAN/);
  assert.ok(guild._banned.includes(bobMember.id));
  assert.match(embedText((await sendMsg(`!unban ${bobMember.id}`))[0]), /ĐÃ GỠ BAN/);
  assert.ok(guild._unbanned.includes(bobMember.id));
  assert.match(embedText((await sendMsg('!slowmode 5'))[0]), /5 giây/);
  assert.match(embedText((await sendMsg('!lock Bảo trì'))[0]), /KHÓA/);
  assert.match(embedText((await sendMsg('!unlock'))[0]), /MỞ KHÓA/);
  assert.match(embedText((await sendMsg('!clear 10'))[0]), /Đã xóa \*\*10\*\* tin nhắn/);
  await onMessageDelete({ guild, author: bobMember.user, channel: chGeneral, content: 'Tin nhắn bị xóa' });
  await onGuildMemberRemove(newMember);

  // Non-admin cannot run Mod commands
  assert.match(embedText((await sendMsg(`!kick <@${adminMember.id}>`, { member: bobMember }))[0]), /Bạn cần quyền/);

  // 8. Slash Command test (/daily & /serverinfo)
  const slashOut = [];
  await handleSlashCommand({
    commandName: 'serverinfo',
    user: adminMember.user,
    member: adminMember,
    guild,
    channel: chGeneral,
    client: { user: { id: BOT_ID } },
    options: { data: [] },
    deferReply: async () => {},
    editReply: async (p) => { slashOut.push(p); return p; },
    followUp: async (p) => { slashOut.push(p); return p; },
  }, testOpts);
  assert.match(embedText(slashOut[0]), /MasterStupid Server/);

  // 9. Watchdog must NOT auto-restart manually stopped services!
  const { runMonitorCheck, isServicePaused, setServicePaused } = require('./lib/vps_ops');
  const pauseTmp = path.join(__dirname, '.test-paused.json');
  process.env.VPS_PAUSE_FILE = pauseTmp;
  if (fs.existsSync(pauseTmp)) fs.unlinkSync(pauseTmp);
  assert.match(embedText((await sendMsg('!monitor pause hocvu'))[0]), /tạm dừng Watchdog.*HocVu AI/);
  assert.strictEqual(isServicePaused('hocvu'), true);
  const wdAlerts = [];
  const failCtx = {
    httpReq: async (_m, url) => (url.includes(':8000') ? { ok: false, status: 502 } : { ok: true, status: 200 }),
    sendMessage: async (_id, text) => wdAlerts.push(text),
  };
  await runMonitorCheck(failCtx, { manual: false });
  await runMonitorCheck(failCtx, { manual: false });
  await runMonitorCheck(failCtx, { manual: false });
  assert.strictEqual(wdAlerts.length, 0, 'paused service must never trigger watchdog alert or auto-restart');
  const manCheck = await runMonitorCheck(failCtx, { manual: true, notifyChatId: adminMember.id });
  assert.match(manCheck, /Đang tắt chủ động.*HocVu AI/);
  assert.match(embedText((await sendMsg('!monitor resume hocvu'))[0]), /bật lại Watchdog.*HocVu AI/);
  assert.strictEqual(isServicePaused('hocvu'), false);
  setServicePaused('hocvu', false);
  if (fs.existsSync(pauseTmp)) fs.unlinkSync(pauseTmp);
  delete process.env.VPS_PAUSE_FILE;

  // Cleanup test artifact
  if (fs.existsSync(DATA_FILE)) fs.unlinkSync(DATA_FILE);
  if (fs.existsSync(DATA_FILE + '.bak')) fs.unlinkSync(DATA_FILE + '.bak');
  console.log('ALL DISCORD SUPER BOT + SERVER MODERATION TESTS PASSED!');
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
