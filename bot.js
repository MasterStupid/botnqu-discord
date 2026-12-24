'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const {
  Client,
  GatewayIntentBits,
  Partials,
  Options,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SlashCommandBuilder,
  REST,
  Routes,
  ActivityType,
} = require('discord.js');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(path.join(os.homedir(), 'hocvu', '.env'));
loadEnvFile(path.join(os.homedir(), 'so-tay-nhieu-ky', '.env'));

const {
  db,
  saveDb,
  getUser,
  getGuildCfg,
  awardXp,
  checkCooldown,
  setCooldown,
  parseReminderTime,
  suggestCommands,
  randInt,
} = require('./lib/store');
const { handleEconomy } = require('./lib/economy');
const { handleGames } = require('./lib/games');
const { handleHuntAndShop, ANIMALS, ANIMAL_BY_ID, TIERS, rollTier } = require('./lib/hunt');
const { handleBattle, resolveUserTeam } = require('./lib/battle');
const { trackQuest } = require('./lib/quests');
const { handleWeapons } = require('./lib/weapons');
const { handlePrayAndAutoHunt } = require('./lib/autohunt');
const { handleWordAndCountCommands, handlePassiveWordOrCount } = require('./lib/word_count_games');
const { handleAvatar } = require('./lib/avatar');
const { handleUtilsAndAi, callGemini, COMMAND_INDEX } = require('./lib/utils_ai');
const { handleVpsOps, startWatchdog } = require('./lib/vps_ops');
const { handleFinance } = require('./lib/finance');
const { handleSocial } = require('./lib/social');
const { handleLiveAndBlog } = require('./lib/live_blog');
const {
  handleDiscordMod,
  handleModButton,
  onGuildMemberAdd,
  onGuildMemberRemove,
  onMessageDelete,
} = require('./lib/discord_mod');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN || '';
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const DEFAULT_PREFIX = process.env.BOT_PREFIX || '!';
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_URL = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

const userQueues = new Map();

const BARE_COMMANDS = new Set([
  'start', 'help', 'menu', 'tat', 'alias', 'shortcuts', 'tim', 'search', 'ping', 'myid', 'id',
  'daily', 'd', 'cd', 'ready', 'hoichieu', 'cooldown', 'quest', 'quests', 'nv', 'q', 'setname', 'doiten',
  'cash', 'bal', 'money', 'c', 'b', 'dep', 'deposit', 'with', 'withdraw', 'give', 'pay', 'chuyen', 'transfer', 'gv',
  'work', 'w', 'beg', 'crime', 'rob', 'trom',
  'cf', 'coinflip', 'slot', 's', 'bj', 'blackjack', 'hit', 'stand', 'dan', 'double', 'x2',
  'dice', 'tx', 'rps', 'ott', '8ball', 'pick', 'choose',
  'hunt', 'h', 'zoo', 'z', 'sell', 'sl', 'shop', 'cuahang', 'sh', 'buy', 'inv', 'bag', 'i', 'use', 'u',
  'open', 'op', 'lb', 'cr', 'gc', 'wb', 'wc',
  'gems', 'gem', 'ngoc', 'gm', 'fuse', 'ghep', 'upgrade', 'fs', 'fg',
  'equip', 'trangbi', 'weapon', 'wp', 'weapons', 'eq', 'tb', 'unequip', 'thao', 'ueq',
  'pray', 'caunguyen', 'pr', 'curse', 'nguyenrua', 'cs', 'luck', 'lk',
  'autohunt', 'ah', 'huntbot', 'hb',
  'noitu', 'nt', 'dem', 'count', 'counting', 'cnt',
  'avatar', 'avt', 'av', 'setavatar',
  'battle', 'bt', 'bat', 'pvp', 'danh', 'team', 'doi', 'tm', 'nhan', 'huykeo', 'acceptbattle', 'rejectbattle',
  'chi', 'thu', 'thongke', 'sothuchi', 'tk', 'xoachi', 'delchi', 'setbank', 'vietqr', 'qrpay', 'chia', 'split',
  'hug', 'pat', 'slap', 'bonk', 'poke', 'kiss', 'cry', 'dance', 'smile', 'blush',
  'ship', 'ghepdoi', 'marry', 'cauhon', 'accept', 'reject', 'divorce', 'lyhon', 'roast', 'cakhia', 'khen',
  'tygia', 'fx', 'rate', 'crypto', 'coin', 'wiki', 'tin', 'news', 'posts', 'blog', 'post', 'draft',
  'nhac', 'remind', 'note', 'todo', 'poll', 'vote', 'calc', 'weather', 'qr',
  'cat', 'dog', 'meme', 'ai', 'aichat', 'dich', 'tomtat', 'rank', 'profile', 'me', 'rk', 'pf', 'top', 'leaderboard',
  'vps', 'sys', 'restart', 'stop', 'logs', 'deploy', 'backup', 'monitor',
  'setprefix', 'prefix', 'botchannel', 'noprefix', 'welcome', 'goodbye', 'autorole', 'rolepanel',
  'modlog', 'ticket', 'kick', 'ban', 'unban', 'mute', 'timeout', 'unmute',
  'warn', 'warnings', 'clearwarn', 'clear', 'purge', 'slowmode', 'lock', 'unlock',
  'serverinfo', 'sv', 'userinfo', 'ui',
]);

const CANONICAL_COMMANDS = COMMAND_INDEX.map((c) => c.cmd);

function httpReq(method, urlStr, payload, headers = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = payload === undefined || payload === null ? '' : JSON.stringify(payload);
    const lib = u.protocol === 'https:' ? https : http;
    const reqHeaders = { ...headers };
    if (method !== 'GET' && body) {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }
    const req = lib.request(
      u,
      { method, family: 4, agent: false, timeout: timeoutMs, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch {}
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, headers: res.headers, data, raw });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    if (method !== 'GET' && body) req.write(body);
    req.end();
  });
}

function pickEmbedColor(category) {
  const map = {
    eco: 0xf1c40f,
    game: 0xe67e22,
    battle: 0xe74c3c,
    hunt: 0x2ecc71,
    gems: 0x9b59b6,
    weapon: 0x3498db,
    social: 0xe84393,
    word: 0x1abc9c,
    vps: 0x34495e,
    util: 0x5865f2,
  };
  return map[category] || 0x5865f2;
}

function buildEmbed(text, category = 'util', imageUrl = '') {
  const raw = String(text || '').trim().slice(0, 4000);
  const lines = raw.split('\n');
  const embed = new EmbedBuilder().setColor(pickEmbedColor(category));
  if (lines.length >= 2 && lines[0].length <= 120) {
    embed.setTitle(lines[0]);
    embed.setDescription(lines.slice(1).join('\n').slice(0, 3900));
  } else {
    embed.setDescription(raw || '...');
  }
  if (imageUrl && /^https?:\/\//i.test(imageUrl)) {
    embed.setImage(imageUrl);
  }
  return embed;
}

function buildActionButtonsForState(cmd, userId, replyText) {
  // 1. Nút bấm trực tiếp cho Blackjack khi ván đang mở
  if (db.blackjack && db.blackjack[userId] && (cmd === '/bj' || cmd === '/blackjack' || cmd === '/hit')) {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`game:hit:${userId}`).setLabel('🃏 Rút bài').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`game:stand:${userId}`).setLabel('✋ Dằn bài').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`game:double:${userId}`).setLabel('💰 X2 cược').setStyle(ButtonStyle.Danger)
      ),
    ];
  }
  // 2. Nút bấm Nhận / Từ chối kèo PvP cược xu
  if (replyText && replyText.includes('THÁCH ĐẤU PVP!')) {
    const pendingTarget = Object.entries(db.pvpChallenges || {}).find(([, ch]) => ch.fromId === userId);
    if (pendingTarget) {
      const targetId = pendingTarget[0];
      return [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`pvp:accept:${targetId}`).setLabel('⚔️ Nhận kèo').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`pvp:reject:${targetId}`).setLabel('🏳️ Từ chối').setStyle(ButtonStyle.Danger)
        ),
      ];
    }
  }
  // 3. Nút bấm Đồng ý / Từ chối cầu hôn
  if (replyText && replyText.includes('CẦU HÔN')) {
    const pendingProp = Object.entries(db.proposals || {}).find(([, p]) => p.fromId === userId);
    if (pendingProp) {
      const targetId = pendingProp[0];
      return [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`marry:accept:${targetId}`).setLabel('💍 Đồng ý').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`marry:reject:${targetId}`).setLabel('💔 Từ chối').setStyle(ButtonStyle.Danger)
        ),
      ];
    }
  }
  return [];
}

/**
 * Parse tin nhắn Discord:
 * - Prefix server (mặc định '!', đổi bằng !setprefix), hoặc '/', '.'
 * - Mention @BotName ở đầu tin nhắn
 * - Không cần prefix khi ở DM hoặc kênh đã bật !botchannel on
 */
function parseDiscordCommand(rawText, user, chatId, { prefix = DEFAULT_PREFIX, allowBare = false, botId = '' } = {}) {
  let trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  // Bỏ @BotName ở đầu tin nhắn nếu có
  let mentionedBot = false;
  if (botId) {
    const mMention = trimmed.match(new RegExp(`^<@!?${botId}>\\s*`));
    if (mMention) {
      mentionedBot = true;
      trimmed = trimmed.slice(mMention[0].length).trim();
    }
  }
  if (!trimmed) return null;
  const low = trimmed.toLowerCase();

  // 0. Ưu tiên Nối Từ nếu phòng đang mở ván và không có prefix tường minh
  const activeWordGame = chatId && db.wordChains && db.wordChains[chatId];
  const startsWithPrefix = trimmed.startsWith(prefix) || /^[/!.]/.test(trimmed);
  if (activeWordGame && activeWordGame.active && !startsWithPrefix && !mentionedBot) {
    const wcParts = low.replace(/[.,!?;:'"()[\]{}]/g, '').trim().split(/\s+/);
    if (wcParts.length === 2 && !['noitu', 'nt'].includes(wcParts[0])) {
      const stripVn = (s) => s.replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (wcParts[0] === activeWordGame.nextSyllable || stripVn(wcParts[0]) === stripVn(activeWordGame.nextSyllable)) {
        return null;
      }
    }
  }

  // 1. Lối tắt ngữ cảnh Blackjack / Cầu hôn / PvP
  if (db.blackjack && db.blackjack[user.id]) {
    const bare = low.replace(/^[/!.]/, '');
    if (['h', 'hit', 'rut', 'rút'].includes(bare)) return { cmd: '/hit', arg: '', explicit: false };
    if (['s', 'stand', 'dan', 'dằn'].includes(bare)) return { cmd: '/stand', arg: '', explicit: false };
    if (['d', 'x2', 'double'].includes(bare)) return { cmd: '/double', arg: '', explicit: false };
  }
  if (db.proposals && db.proposals[user.id]) {
    if (['dong y', 'đồng ý', 'ok', 'yes', 'accept'].includes(low)) return { cmd: '/accept', arg: '', explicit: false };
    if (['tu choi', 'từ chối', 'no', 'reject'].includes(low)) return { cmd: '/reject', arg: '', explicit: false };
  }
  if (db.pvpChallenges && db.pvpChallenges[user.id]) {
    if (['nhan', 'nhận', 'dong y', 'đồng ý', 'ok', 'yes', 'accept'].includes(low)) return { cmd: '/acceptbattle', arg: '', explicit: false };
    if (['huykeo', 'tu choi', 'từ chối', 'no', 'reject'].includes(low)) return { cmd: '/rejectbattle', arg: '', explicit: false };
  }

  // 2. Prefix tường minh của Server (vd: !, ., o!) hoặc '/'
  let body = '';
  let explicit = false;
  if (prefix && trimmed.startsWith(prefix)) {
    body = trimmed.slice(prefix.length).trim();
    explicit = true;
  } else if (/^[/!.][a-zA-Z0-9_]+/.test(trimmed)) {
    body = trimmed.slice(1).trim();
    explicit = true;
  }

  if (explicit) {
    if (!body) return null;
    const sp = body.indexOf(' ');
    const head = (sp === -1 ? body : body.slice(0, sp)).toLowerCase();
    if (!/^[a-z0-9_]+$/.test(head)) return null;
    const arg = sp === -1 ? '' : body.slice(sp + 1).trim();
    return { cmd: `/${head}`, arg, explicit: true };
  }

  // 3. Lệnh không cần prefix (khi ở DM, kênh !botchannel on, hoặc có @BotName ở đầu)
  if (!allowBare && !mentionedBot) return null;
  const sp = trimmed.indexOf(' ');
  const firstWord = (sp === -1 ? trimmed : trimmed.slice(0, sp)).toLowerCase();
  const arg = sp === -1 ? '' : trimmed.slice(sp + 1).trim();
  if (BARE_COMMANDS.has(firstWord)) {
    const firstArg = arg.split(/\s+/)[0] || '';
    const firstArgLow = firstArg.toLowerCase();

    if (firstWord === 'u') {
      const validUseHead =
        /^(gem|gems|ngoc|auto|g|lucky|lk|co|banknote|bn|so|padlock|pl|khoa|huntgem|luckgem|battlegem|lootbox|lb|crate|cr|gc|wbox|wb|wc|[hlb]g[1-7]?)$/i;
      if (!firstArgLow || !validUseHead.test(firstArgLow)) return null;
    } else if (firstWord === 'q') {
      if (arg && !['rr', 'reroll', 'doi', 'roll', 'all', 'a', 'tt', 'thanhtuu', 'milestone'].includes(firstArgLow)) return null;
    } else if (firstWord === 'i' || firstWord === 'c') {
      if (arg) return null;
    } else if (firstWord === 'b') {
      if (arg && arg.split(/\s+/).length > 4) return null;
    } else if (firstWord.length === 1 && arg && !/^(all|max|half|het|nua|\d)/i.test(arg)) {
      return null;
    }

    if (firstWord === 'tb' && arg && !/^(auto|a|up|upgrade|nangcap|sell|sl|ban|w\d+)$/i.test(firstArgLow)) return null;
    if ((firstWord === 'chi' || firstWord === 'thu') && (!firstArg || !/^\d/.test(firstArg))) return null;
    if (firstWord === 'nhac' && arg && !['list', 'del'].includes(firstArgLow) && !parseReminderTime(firstArg)) return null;
    if (firstWord === 'tin' && arg && !['moi', 'congnghe', 'kinhdoanh', 'thegioi', 'thethao', 'giaoduc'].includes(arg.toLowerCase())) return null;
    return { cmd: `/${firstWord}`, arg, explicit: false };
  }

  return null;
}

/**
 * Tạo adapter context thống nhất để mọi module trong lib/ gửi Embed/Ảnh đẹp lên Discord!
 */
function createDiscordCtx(message, opts = {}) {
  const categoryRef = { current: 'util' };
  const replyFn = opts.replyFn || ((payload) => message.reply(payload));
  const sendTypingFn = opts.sendTypingFn || (() => (message.channel?.sendTyping ? message.channel.sendTyping().catch(() => {}) : Promise.resolve()));

  return {
    httpReq: opts.httpReq || httpReq,
    delayOverrideMs: opts.delayOverrideMs,
    geminiKey: opts.geminiKey !== undefined ? opts.geminiKey : GEMINI_KEY,
    geminiUrl: opts.geminiUrl !== undefined ? opts.geminiUrl : GEMINI_URL,
    geminiModel: opts.geminiModel !== undefined ? opts.geminiModel : GEMINI_MODEL,
    setCategory(cat) { categoryRef.current = cat; },
    sendTyping: async () => { await sendTypingFn(); },
    sendMessage: async (_chatId, text, components = []) => {
      const embed = buildEmbed(text, categoryRef.current);
      return replyFn({ embeds: [embed], components });
    },
    sendPhoto: async (_chatId, photoUrl, caption = '') => {
      const embed = buildEmbed(caption || '🖼️ Hình ảnh', categoryRef.current, photoUrl);
      return replyFn({ embeds: [embed] });
    },
    sendAnimatedTwoStep: async (firstText, secondText, delayMs = 2000, category = 'game') => {
      const firstEmbed = buildEmbed(firstText, category);
      const sent = await replyFn({ embeds: [firstEmbed] });
      const waitMs = typeof opts.delayOverrideMs === 'number' ? opts.delayOverrideMs : delayMs;
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const secondEmbed = buildEmbed(secondText, category);
      if (sent && typeof sent.edit === 'function') {
        await sent.edit({ embeds: [secondEmbed] });
      } else {
        await replyFn({ embeds: [secondEmbed] });
      }
    },
  };
}

async function runCoreCommand(cmd, arg, user, message, ctx, { mentionedUser = null, isGroup = true, passiveLvUp = '' } = {}) {
  const chatId = message.channel.id;
  const t0 = Date.now();

  // 0. Lệnh Quản lý Server Discord (Moderation, Welcome, AutoRole, Ticket, ModLog, ServerInfo, SetPrefix)
  if (await handleDiscordMod(cmd, arg, message, user)) {
    return true;
  }

  // 1. Kinh tế & Nhiệm vụ
  const ecoReply = handleEconomy(cmd, arg, user, chatId, { mentionedUser });
  if (ecoReply !== null) {
    ctx.setCategory('eco');
    await ctx.sendMessage(chatId, ecoReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
    return true;
  }

  // 2. Mini-game & Casino (hiệu ứng edit Embed sau 2 giây + nút bấm Blackjack!)
  const gameReply = handleGames(cmd, arg, user);
  if (gameReply !== null) {
    ctx.setCategory('game');
    if (typeof gameReply === 'object' && gameReply.first && gameReply.second) {
      await ctx.sendAnimatedTwoStep(
        gameReply.first,
        gameReply.second + (passiveLvUp ? `\n\n${passiveLvUp}` : ''),
        gameReply.delayMs || 2000,
        'game'
      );
    } else {
      const btns = buildActionButtonsForState(cmd, user.id, gameReply);
      await ctx.sendMessage(chatId, gameReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''), btns);
    }
    return true;
  }

  // 3. Battle & Team (hiệu ứng edit Embed sau 2 giây + nút bấm Nhận/Từ chối PvP!)
  const battleReply = handleBattle(cmd, arg, user, { mentionedUser });
  if (battleReply !== null) {
    ctx.setCategory('battle');
    if (typeof battleReply === 'object' && battleReply.first && battleReply.second) {
      await ctx.sendAnimatedTwoStep(
        battleReply.first,
        battleReply.second + (passiveLvUp ? `\n\n${passiveLvUp}` : ''),
        battleReply.delayMs || 2000,
        'battle'
      );
    } else {
      const btns = buildActionButtonsForState(cmd, user.id, battleReply);
      await ctx.sendMessage(chatId, battleReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''), btns);
    }
    return true;
  }

  // 4. Săn thú 7 bậc (Special), Ngọc 7 cấp, Ghép ngọc, Shop, Hòm (lb/cr/wc), Bán thú
  const huntReply = handleHuntAndShop(cmd, arg, user);
  if (huntReply !== null) {
    ctx.setCategory(['/gems', '/gem', '/ngoc', '/gm', '/fuse', '/ghep', '/fs', '/fg'].includes(cmd) ? 'gems' : 'hunt');
    await ctx.sendMessage(chatId, huntReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
    return true;
  }

  // 5. Trang bị cho thú
  const weaponReply = handleWeapons(cmd, arg, user, { ANIMALS, ANIMAL_BY_ID, resolveUserTeam, trackQuest });
  if (weaponReply !== null) {
    ctx.setCategory('weapon');
    await ctx.sendMessage(chatId, weaponReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
    return true;
  }

  // 6. Pray / Curse & Tự động bắt thú HuntBot
  const prayAhReply = handlePrayAndAutoHunt(cmd, arg, user, { mentionedUser }, { ANIMALS, TIERS, rollTier, trackQuest });
  if (prayAhReply !== null) {
    ctx.setCategory('hunt');
    await ctx.sendMessage(chatId, prayAhReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
    return true;
  }

  // 7. Nối từ & Đếm từ 1 đến vô cực
  const wcReply = handleWordAndCountCommands(cmd, arg, user, chatId, isGroup);
  if (wcReply !== null) {
    ctx.setCategory('word');
    await ctx.sendMessage(chatId, wcReply + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
    return true;
  }

  // 8. Custom Avatar (gửi ảnh thật qua Embed)
  ctx.setCategory('social');
  if (await handleAvatar(cmd, arg, user, chatId, ctx)) return true;

  // 9. VPS Ops, Tài chính VietQR, Social Anime, Live/Blog, Tiện ích & AI Gemini
  ctx.setCategory('vps');
  if (await handleVpsOps(cmd, arg, user, chatId, ctx)) return true;
  ctx.setCategory('eco');
  if (await handleFinance(cmd, arg, user, chatId, ctx)) return true;
  ctx.setCategory('social');
  if (await handleSocial(cmd, arg, user, chatId, ctx)) return true;
  ctx.setCategory('util');
  if (await handleLiveAndBlog(cmd, arg, user, chatId, ctx)) return true;
  if (await handleUtilsAndAi(cmd, arg, user, chatId, t0, ctx)) return true;

  return false;
}

async function processDiscordMessage(message, opts = {}) {
  if (!message || message.author?.bot) return;
  const rawText = String(message.content || '').trim();
  if (!rawText) return;

  const chatId = message.channel.id;
  const isGroup = Boolean(message.guild);
  const guildCfg = message.guild ? getGuildCfg(message.guild.id) : null;
  const prefix = guildCfg ? guildCfg.prefix : DEFAULT_PREFIX;
  const allowBare = !isGroup || Boolean(guildCfg && guildCfg.botChannels.includes(chatId));
  const botId = opts.botId || message.client?.user?.id || '';

  const senderId = String(message.author.id);
  const senderName = message.member?.displayName || message.author.globalName || message.author.username || '';
  const user = getUser(senderId, senderName);
  user.msgs += 1;

  // Nếu user chưa tự đặt avatar riêng, đồng bộ sẵn ảnh Discord thật làm ảnh đại diện mặc định
  if ((!user.avatar || !user.avatar.url) && typeof message.author.displayAvatarURL === 'function') {
    if (!user.avatar) user.avatar = { url: '', style: 'adventurer', seed: '', emoji: '', frame: 'macdinh', ownedFrames: ['macdinh'], bio: '' };
    if (!user.avatar.seed) user.avatar.seed = senderName;
  }

  // Passive XP (15s cooldown)
  let passiveLvUp = '';
  if (checkCooldown(user, 'xp', 15000) === 0) {
    setCooldown(user, 'xp');
    passiveLvUp = awardXp(user, randInt(8, 15));
  }
  saveDb();

  const ctx = createDiscordCtx(message, opts);
  const parsed = parseDiscordCommand(rawText, user, chatId, { prefix, allowBare, botId });

  if (!parsed) {
    const wcPassive = handlePassiveWordOrCount(rawText, user, chatId, isGroup);
    if (wcPassive !== null) {
      ctx.setCategory('word');
      await ctx.sendMessage(chatId, wcPassive + (passiveLvUp ? `\n\n${passiveLvUp}` : ''));
      return;
    }
    if (!isGroup && user.aiChatMode && rawText) {
      await ctx.sendTyping(chatId);
      const ans = await callGemini(ctx, chatId, rawText, 'Bạn là trợ lý Discord thân thiện, trả lời ngắn gọn bằng tiếng Việt.');
      await ctx.sendMessage(chatId, ans);
    }
    return;
  }

  const { cmd, arg, explicit } = parsed;

  // Lấy người chơi được @mention đầu tiên (bỏ qua @BotName)
  let mentionedUser = null;
  if (message.mentions && message.mentions.users) {
    const firstMention = [...message.mentions.users.values()].find((u) => String(u.id) !== String(botId));
    if (firstMention) {
      const mMember = message.guild?.members?.cache?.get(firstMention.id);
      mentionedUser = {
        id: String(firstMention.id),
        name: mMember?.displayName || firstMention.globalName || firstMention.username || '',
      };
    }
  }

  try {
    const handled = await runCoreCommand(cmd, arg, user, message, ctx, { mentionedUser, isGroup, passiveLvUp });
    if (!handled && explicit) {
      const hints = suggestCommands(cmd, CANONICAL_COMMANDS, 3);
      const tip = hints.length
        ? `Có phải ý bạn là: ${hints.join(', ')}?`
        : `Gõ \`${prefix}menu\` hoặc \`${prefix}tat\` để xem hướng dẫn nhé!`;
      await ctx.sendMessage(chatId, `❓ Không có lệnh \`${cmd}\`.\n💡 ${tip}`);
    }
  } catch (err) {
    console.error(`[DiscordBot] Loi xu ly lenh ${cmd}:`, err);
    await ctx.sendMessage(chatId, `⚠️ Lệnh \`${cmd}\` gặp lỗi: ${err.message}`);
  }
}

function handleDiscordMessage(message, opts = {}) {
  const key = String(message?.author?.id || message?.channel?.id || 'global');
  const prev = userQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => processDiscordMessage(message, opts))
    .finally(() => {
      if (userQueues.get(key) === next) userQueues.delete(key);
    });
  userQueues.set(key, next);
  return next;
}

// ── Slash Commands Definition (tự đăng ký với Discord REST API khi khởi động) ──
function buildSlashCommands() {
  const strOpt = (name, desc, req = false) => (o) => o.setName(name).setDescription(desc).setRequired(req);
  const userOpt = (name, desc, req = false) => (o) => o.setName(name).setDescription(desc).setRequired(req);
  const chOpt = (name, desc, req = false) => (o) => o.setName(name).setDescription(desc).setRequired(req);
  const roleOpt = (name, desc, req = false) => (o) => o.setName(name).setDescription(desc).setRequired(req);

  return [
    new SlashCommandBuilder().setName('menu').setDescription('Xem hướng dẫn lệnh Discord Super Bot').addStringOption(strOpt('nhom', 'Nhóm: mod, hunt, game, eco, social, fin, live, util, ai, vps, tat')),
    new SlashCommandBuilder().setName('tat').setDescription('Xem bảng toàn bộ lệnh viết tắt (lb, cr, wc, gm, fs, eq...)'),
    new SlashCommandBuilder().setName('daily').setDescription('Điểm danh hàng ngày nhận xu + chuỗi ngày + rơi hòm'),
    new SlashCommandBuilder().setName('cash').setDescription('Xem ví tiền, ngân hàng, ngọc & hiệu ứng đang bật'),
    new SlashCommandBuilder().setName('cd').setDescription('Xem tất cả lệnh đã hồi chiêu & trạng thái HuntBot'),
    new SlashCommandBuilder().setName('quest').setDescription('Xem Nhiệm vụ Ngày/Tuần/Thành Tựu').addStringOption(strOpt('muc', 'Để trống, hoặc: reroll | all')),
    new SlashCommandBuilder().setName('hunt').setDescription('Đi săn thú 7 bậc độ hiếm (có Special!) + rơi hòm'),
    new SlashCommandBuilder().setName('zoo').setDescription('Xem vườn thú & điểm Zoo của bạn'),
    new SlashCommandBuilder().setName('sell').setDescription('Bán thú lấy xu').addStringOption(strOpt('loai', 'all | dup | all force | thuong..special | tên thú', true)),
    new SlashCommandBuilder().setName('battle').setDescription('Đấu thú PvE/Boss hoặc thách đấu PvP cược xu').addUserOption(userOpt('doithu', 'Tag người chơi để PvP (để trống = đấu Quái/Boss)')).addStringOption(strOpt('cuoc', 'Số xu cược PvP (vd: 10k, 100k)')),
    new SlashCommandBuilder().setName('team').setDescription('Xem hoặc xếp đội hình 3 thú chiến đấu').addStringOption(strOpt('lenh', 'Để trống, hoặc: auto | set <thú1> <thú2> <thú3>')),
    new SlashCommandBuilder().setName('cf').setDescription('Tung đồng xu chuẩn OwO (cf all = Ngửa all-in!)').addStringOption(strOpt('cuoc', 'Số xu hoặc all / half / 5k', true)).addStringOption(strOpt('mat', 'n (ngửa) hoặc s (sấp)')),
    new SlashCommandBuilder().setName('slot').setDescription('Quay hũ 3 ô (777 nổ hũ x10)').addStringOption(strOpt('cuoc', 'Số xu hoặc all / half', true)),
    new SlashCommandBuilder().setName('bj').setDescription('Chơi Blackjack 21 điểm có nút bấm Rút/Dằn/X2').addStringOption(strOpt('cuoc', 'Số xu cược (vd: 100, 10k, all)', true)),
    new SlashCommandBuilder().setName('gems').setDescription('Xem bảng Ngọc 7 cấp (C1→C7) & ngọc đang đeo'),
    new SlashCommandBuilder().setName('fuse').setDescription('Ghép 3 viên ngọc cùng cấp lên cấp cao hơn').addStringOption(strOpt('ma', 'Mã ngọc (vd: hg1, lg2) hoặc all')),
    new SlashCommandBuilder().setName('equip').setDescription('Xem & lắp Trang bị cho thú').addStringOption(strOpt('lenh', 'auto | <w1> <thú> | upgrade <w1> | sell <w1|all>')),
    new SlashCommandBuilder().setName('pray').setDescription('Cầu nguyện tăng tỉ lệ may mắn (tới +60%)').addUserOption(userOpt('nguoi', 'Tag bạn bè để cầu nguyện (+5 điểm cho họ!)')),
    new SlashCommandBuilder().setName('autohunt').setDescription('Máy tự động bắt thú HuntBot').addStringOption(strOpt('lenh', 'Để trống (xem/nhận), hoặc <xu|max>, up tocdo, stop')),
    new SlashCommandBuilder().setName('open').setDescription('Mở hòm quà / hòm ngọc / hòm trang bị').addStringOption(strOpt('loai', 'all | lb all | cr all | wc all', true)),
    new SlashCommandBuilder().setName('shop').setDescription('Xem cửa hàng vật phẩm'),
    new SlashCommandBuilder().setName('avatar').setDescription('Xem & tùy chỉnh Avatar, khung, emoji, chữ ký').addStringOption(strOpt('lenh', 'style pixel | emoji 🐉 | frame lua | bio ... | <url>')),
    new SlashCommandBuilder().setName('rank').setDescription('Xem hồ sơ Level, XP, Zoo, Battle, Pray').addStringOption(strOpt('kieu', 'Nhập "card" để xem kèm ảnh Avatar')),
    new SlashCommandBuilder().setName('top').setDescription('Xem bảng xếp hạng').addStringOption(strOpt('loai', 'xu | level | zoo | battle | noitu | dem')),
    new SlashCommandBuilder().setName('noitu').setDescription('Trò chơi Nối Từ Tiếng Việt').addStringOption(strOpt('lenh', 'Để trống (đấu Bot) | group | goiy | stop | top | <từ 2 tiếng>')),
    new SlashCommandBuilder().setName('dem').setDescription('Trò chơi Đếm Từ 1 Đến Vô Cực').addStringOption(strOpt('lenh', 'start | <số> | save | top | stop')),
    new SlashCommandBuilder().setName('ai').setDescription('Hỏi đáp AI Gemini').addStringOption(strOpt('cauhoi', 'Câu hỏi của bạn', true)),
    // Quản lý Server Discord
    new SlashCommandBuilder().setName('serverinfo').setDescription('Xem thông tin chi tiết Server Discord'),
    new SlashCommandBuilder().setName('userinfo').setDescription('Xem thông tin thành viên & hồ sơ Super Bot').addUserOption(userOpt('user', 'Chọn thành viên')),
    new SlashCommandBuilder().setName('kick').setDescription('Đuổi thành viên khỏi Server (Mod)').addUserOption(userOpt('user', 'Thành viên cần kick', true)).addStringOption(strOpt('lydo', 'Lý do kick')),
    new SlashCommandBuilder().setName('ban').setDescription('Cấm thành viên khỏi Server (Mod)').addUserOption(userOpt('user', 'Thành viên cần ban', true)).addStringOption(strOpt('lydo', 'Lý do ban')),
    new SlashCommandBuilder().setName('mute').setDescription('Cấm chat (Timeout) thành viên (Mod)').addUserOption(userOpt('user', 'Thành viên cần mute', true)).addStringOption(strOpt('thoigian', '10m, 1h, 1d...', true)).addStringOption(strOpt('lydo', 'Lý do mute')),
    new SlashCommandBuilder().setName('warn').setDescription('Cảnh cáo thành viên (Mod)').addUserOption(userOpt('user', 'Thành viên cần cảnh cáo', true)).addStringOption(strOpt('lydo', 'Lý do cảnh cáo', true)),
    new SlashCommandBuilder().setName('clear').setDescription('Xóa hàng loạt 1–100 tin nhắn (Mod)').addIntegerOption((o) => o.setName('soluong').setDescription('Số tin nhắn cần xóa (1–100)').setRequired(true).setMinValue(1).setMaxValue(100)),
    new SlashCommandBuilder().setName('welcome').setDescription('Cài đặt chào mừng thành viên mới').addStringOption(strOpt('hanhdong', 'set | test | off', true)).addChannelOption(chOpt('kenh', 'Chọn kênh chào mừng')),
    new SlashCommandBuilder().setName('autorole').setDescription('Tự động cấp Role cho thành viên mới').addStringOption(strOpt('hanhdong', 'set | off', true)).addRoleOption(roleOpt('role', 'Chọn Role tự động cấp')),
    new SlashCommandBuilder().setName('ticket').setDescription('Thiết lập hoặc đóng Ticket hỗ trợ').addStringOption(strOpt('hanhdong', 'setup | close', true)).addStringOption(strOpt('tieude', 'Tiêu đề bảng Ticket')),
    new SlashCommandBuilder().setName('modlog').setDescription('Bật/tắt kênh Nhật ký ModLog').addStringOption(strOpt('hanhdong', 'set | off', true)).addChannelOption(chOpt('kenh', 'Chọn kênh ghi nhật ký')),
    new SlashCommandBuilder().setName('vps').setDescription('Xem trạng thái RAM/CPU/Dịch vụ VPS AWS (Chủ bot)'),
  ];
}

async function handleSlashCommand(interaction, opts = {}) {
  const cmd = `/${interaction.commandName}`;
  const args = [];
  let mentionedUser = null;

  if (interaction.options && Array.isArray(interaction.options.data)) {
    for (const opt of interaction.options.data) {
      if (opt.user) {
        if (!mentionedUser) {
          mentionedUser = {
            id: String(opt.user.id),
            name: opt.member?.displayName || opt.user.globalName || opt.user.username || '',
          };
        }
        args.push(`<@${opt.user.id}>`);
      } else if (opt.channel) {
        args.push(`<#${opt.channel.id}>`);
      } else if (opt.role) {
        args.push(`<@&${opt.role.id}>`);
      } else if (opt.value !== undefined && opt.value !== null && String(opt.value).trim() !== '') {
        args.push(String(opt.value).trim());
      }
    }
  }
  const arg = args.join(' ');
  const senderId = String(interaction.user.id);
  const senderName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username || '';
  const user = getUser(senderId, senderName);

  await interaction.deferReply();
  let repliedOnce = false;
  const fakeMessage = {
    author: interaction.user,
    member: interaction.member,
    guild: interaction.guild,
    channel: interaction.channel,
    client: interaction.client,
    reply: async (payload) => {
      if (!repliedOnce) {
        repliedOnce = true;
        return interaction.editReply(payload);
      }
      return interaction.followUp(payload);
    },
  };

  const ctx = createDiscordCtx(fakeMessage, {
    ...opts,
    replyFn: fakeMessage.reply,
    sendTypingFn: () => Promise.resolve(),
  });

  try {
    await runCoreCommand(cmd, arg, user, fakeMessage, ctx, {
      mentionedUser,
      isGroup: Boolean(interaction.guild),
    });
    if (!repliedOnce) {
      await interaction.editReply({ content: '✅ Đã xử lý lệnh.' });
    }
  } catch (err) {
    console.error(`[Slash] Loi ${cmd}:`, err);
    await fakeMessage.reply({ content: `⚠️ Lỗi lệnh \`${cmd}\`: ${err.message}` });
  }
}

async function handleButtonInteraction(interaction, opts = {}) {
  // 1. Nút Quản lý Server (Role Panel & Ticket)
  if (await handleModButton(interaction)) return;

  const customId = String(interaction.customId || '');
  const [group, action, targetUid] = customId.split(':');
  if (!group || !action || !targetUid) return;

  if (String(interaction.user.id) !== String(targetUid)) {
    await interaction.reply({ content: '⛔ Nút bấm này không dành cho bạn!', ephemeral: true });
    return;
  }

  let cmd = '';
  if (group === 'game') cmd = `/${action}`; // /hit, /stand, /double
  else if (group === 'pvp') cmd = action === 'accept' ? '/acceptbattle' : '/rejectbattle';
  else if (group === 'marry') cmd = action === 'accept' ? '/accept' : '/reject';
  else return;

  await interaction.deferReply();
  const user = getUser(interaction.user.id, interaction.member?.displayName || interaction.user.username);
  let repliedOnce = false;
  const fakeMessage = {
    author: interaction.user,
    member: interaction.member,
    guild: interaction.guild,
    channel: interaction.channel,
    client: interaction.client,
    reply: async (payload) => {
      if (!repliedOnce) {
        repliedOnce = true;
        return interaction.editReply(payload);
      }
      return interaction.followUp(payload);
    },
  };
  const ctx = createDiscordCtx(fakeMessage, { ...opts, replyFn: fakeMessage.reply, sendTypingFn: () => Promise.resolve() });
  await runCoreCommand(cmd, '', user, fakeMessage, ctx, { isGroup: Boolean(interaction.guild) });
}

async function registerSlashCommands(clientId, token) {
  if (!clientId || !token) return;
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    const body = buildSlashCommands().map((c) => c.toJSON());
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log(`[DiscordBot] Da dang ky ${body.length} Slash Commands thanh cong!`);
  } catch (err) {
    console.error('[DiscordBot] Loi dang ky Slash Commands:', err.message);
  }
}

function startDiscordBot() {
  if (!DISCORD_TOKEN || DISCORD_TOKEN.includes('DAN_BOT_TOKEN')) {
    console.error('❌ Thiếu DISCORD_TOKEN hợp lệ trong file .env! Xem hướng dẫn trong .env.example.');
    process.exit(1);
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
    // Tối ưu bộ nhớ cho VPS 2 GB RAM: chỉ giữ tối đa 30 tin/kênh và tự dọn mỗi 5 phút
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 30,
      ReactionManager: 10,
      PresenceManager: 0,
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      messages: { interval: 300, lifetime: 600 },
    },
  });

  client.once('clientReady', async () => {
    console.log(`✅ Discord Super Bot đã online: ${client.user.tag} (${client.guilds.cache.size} server)`);
    client.user.setActivity(`${DEFAULT_PREFIX}menu | /menu | ${DEFAULT_PREFIX}tat`, { type: ActivityType.Playing });

    const appId = DISCORD_CLIENT_ID || client.application?.id || client.user.id;
    await registerSlashCommands(appId, DISCORD_TOKEN);

    // Reminder loop mỗi 5 giây
    setInterval(async () => {
      const now = Date.now();
      const due = db.reminders.filter((r) => r.dueAt <= now);
      if (!due.length) return;
      db.reminders = db.reminders.filter((r) => r.dueAt > now);
      saveDb();
      for (const r of due) {
        try {
          const ch = client.channels.cache.get(r.chatId) || await client.channels.fetch(r.chatId).catch(() => null);
          if (ch && typeof ch.send === 'function') {
            await ch.send({ embeds: [buildEmbed(`⏰ ĐẾN GIỜ NHẮC VIỆC!\n📌 ${r.text}`, 'util')] });
          }
        } catch {}
      }
    }, 5000);

    // Watchdog giám sát VPS 24/7 (gửi DM cho ADMIN_USER_IDS nếu dịch vụ sập)
    startWatchdog({
      httpReq,
      sendMessage: async (uid, text) => {
        try {
          const u = await client.users.fetch(uid);
          if (u) await u.send({ embeds: [buildEmbed(text, 'vps')] });
        } catch {}
      },
    });
  });

  client.on('messageCreate', (message) => {
    handleDiscordMessage(message);
  });

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction);
      } else if (interaction.isButton()) {
        await handleButtonInteraction(interaction);
      }
    } catch (err) {
      console.error('[DiscordBot] Loi interactionCreate:', err);
    }
  });

  client.on('guildMemberAdd', (member) => onGuildMemberAdd(member));
  client.on('guildMemberRemove', (member) => onGuildMemberRemove(member));
  client.on('messageDelete', (message) => onMessageDelete(message));

  client.login(DISCORD_TOKEN);
}

if (require.main === module) {
  startDiscordBot();
}

module.exports = {
  handleDiscordMessage,
  handleSlashCommand,
  handleButtonInteraction,
  parseDiscordCommand,
  buildSlashCommands,
};
