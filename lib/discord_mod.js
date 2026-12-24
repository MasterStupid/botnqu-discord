'use strict';

const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  ChannelType,
  AttachmentBuilder,
} = require('discord.js');
const { db, saveDb, getUser, getGuildCfg, fmtNum, formatDuration } = require('./store');
const { getZooStats } = require('./hunt');
const { getTeamPower } = require('./battle');

function parseDurationMs(token) {
  const m = String(token || '').trim().toLowerCase().match(/^(\d+)(s|m|p|h|d)$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!n || n <= 0) return null;
  const unit = m[2];
  if (unit === 's') return n * 1000;
  if (unit === 'm' || unit === 'p') return n * 60 * 1000;
  if (unit === 'h') return n * 3600 * 1000;
  if (unit === 'd') return n * 86400 * 1000;
  return null;
}

function extractId(token) {
  const m = String(token || '').match(/\d{16,22}/);
  return m ? m[0] : '';
}

function formatTemplate(tpl, member) {
  return String(tpl || '')
    .replace(/\{user\}/gi, `<@${member.id}>`)
    .replace(/\{username\}/gi, member.user?.username || member.displayName || 'Thành viên')
    .replace(/\{server\}/gi, member.guild?.name || 'Server')
    .replace(/\{count\}/gi, String(member.guild?.memberCount || 0));
}

async function sendModLog(guild, embed) {
  if (!guild) return;
  const cfg = getGuildCfg(guild.id);
  if (!cfg || !cfg.modLogChannelId) return;
  try {
    const ch = guild.channels.cache.get(cfg.modLogChannelId) || await guild.channels.fetch(cfg.modLogChannelId).catch(() => null);
    if (ch && typeof ch.send === 'function') {
      await ch.send({ embeds: [embed] });
    }
  } catch (err) {
    console.error('[ModLog] Loi gui log:', err.message);
  }
}

function ensureGuildWarnings(guildId, userId) {
  if (!db.warnings || typeof db.warnings !== 'object') db.warnings = {};
  if (!db.warnings[guildId] || typeof db.warnings[guildId] !== 'object') db.warnings[guildId] = {};
  if (!Array.isArray(db.warnings[guildId][userId])) db.warnings[guildId][userId] = [];
  return db.warnings[guildId][userId];
}

function hasPerm(member, perm) {
  if (!member || !member.permissions) return false;
  return member.permissions.has(perm) || member.permissions.has(PermissionFlagsBits.Administrator);
}

async function resolveTargetMember(guild, token) {
  const id = extractId(token);
  if (!id || !guild) return null;
  return guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
}

/**
 * Xử lý toàn bộ lệnh Quản lý Server Discord (prefix hoặc slash).
 * Trả về true nếu lệnh đã được xử lý, false nếu không phải lệnh Mod/Server.
 */
async function handleDiscordMod(cmd, arg, message, user) {
  const MOD_CMDS = new Set([
    '/setprefix', '/prefix', '/botchannel', '/noprefix',
    '/welcome', '/goodbye', '/autorole', '/rolepanel',
    '/modlog', '/ticket',
    '/kick', '/ban', '/unban', '/mute', '/timeout', '/unmute',
    '/warn', '/warnings', '/clearwarn',
    '/clear', '/purge', '/slowmode', '/lock', '/unlock',
    '/serverinfo', '/sv', '/userinfo', '/ui',
  ]);
  if (!MOD_CMDS.has(cmd)) return false;

  const reply = async (payload) => {
    if (typeof payload === 'string') {
      return message.reply({ content: payload });
    }
    return message.reply(payload);
  };

  if (!message.guild) {
    await reply('❌ Lệnh quản lý Server chỉ dùng được bên trong một Server Discord!');
    return true;
  }

  const guild = message.guild;
  const member = message.member;
  const cfg = getGuildCfg(guild.id);
  const parts = arg.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || '').toLowerCase();

  // ── 1. Prefix & Kênh không cần Prefix ──
  if (cmd === '/setprefix' || cmd === '/prefix') {
    if (!parts[0]) {
      await reply(`⚙️ Prefix hiện tại của **${guild.name}** là: \`${cfg.prefix}\`\n👉 Đổi bằng: \`${cfg.prefix}setprefix <ký tự mới>\` (vd: \`${cfg.prefix}setprefix .\`)`);
      return true;
    }
    if (!hasPerm(member, PermissionFlagsBits.ManageGuild)) {
      await reply('⛔ Bạn cần quyền **Manage Server (Quản lý máy chủ)** để đổi prefix.');
      return true;
    }
    const nextPrefix = parts[0].slice(0, 4);
    cfg.prefix = nextPrefix;
    saveDb();
    await reply(`✅ Đã đổi prefix của server **${guild.name}** thành: \`${cfg.prefix}\` (ví dụ: \`${cfg.prefix}menu\`, \`${cfg.prefix}cf all\`).`);
    return true;
  }

  if (cmd === '/botchannel' || cmd === '/noprefix') {
    if (!hasPerm(member, PermissionFlagsBits.ManageChannels)) {
      await reply('⛔ Bạn cần quyền **Manage Channels** để cài đặt kênh không cần prefix.');
      return true;
    }
    const chId = message.channel.id;
    const isOn = cfg.botChannels.includes(chId);
    if (sub === 'on' || sub === 'bat' || (!sub && !isOn)) {
      if (!isOn) cfg.botChannels.push(chId);
      saveDb();
      await reply(`🟢 Đã **BẬT** chế độ gõ lệnh không cần prefix tại <#${chId}>!\nTừ giờ trong kênh này có thể gõ thẳng \`daily\`, \`h\`, \`b\`, \`cf all\`, \`lb all\`, \`cr all\`, \`tat\` mà không cần \`${cfg.prefix}\`!`);
      return true;
    }
    cfg.botChannels = cfg.botChannels.filter((id) => id !== chId);
    saveDb();
    await reply(`⚪ Đã **TẮT** chế độ không cần prefix tại <#${chId}> (dùng lại \`${cfg.prefix}\` hoặc Slash \`/\`).`);
    return true;
  }

  // ── 2. Server Info & User Info ──
  if (cmd === '/serverinfo' || cmd === '/sv') {
    const createdTs = Math.floor((guild.createdTimestamp || Date.now()) / 1000);
    const channels = guild.channels.cache;
    const textCount = channels.filter((c) => c.type === ChannelType.GuildText).size;
    const voiceCount = channels.filter((c) => c.type === ChannelType.GuildVoice).size;
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`🏰 THÔNG TIN SERVER: ${guild.name}`)
      .setThumbnail(guild.iconURL({ size: 256 }) || null)
      .addFields(
        { name: '🆔 Server ID', value: guild.id, inline: true },
        { name: '👑 Chủ sở hữu', value: guild.ownerId ? `<@${guild.ownerId}>` : 'N/A', inline: true },
        { name: '👥 Thành viên', value: fmtNum(guild.memberCount || 0), inline: true },
        { name: '💬 Kênh chat / Thoại', value: `${textCount} chat · ${voiceCount} thoại`, inline: true },
        { name: '🎭 Roles', value: fmtNum(guild.roles.cache.size), inline: true },
        { name: '🚀 Boost', value: `Cấp ${guild.premiumTier || 0} (${guild.premiumSubscriptionCount || 0} boosts)`, inline: true },
        { name: '📅 Ngày tạo', value: `<t:${createdTs}:D> (<t:${createdTs}:R>)`, inline: false },
        { name: '⚙️ Cài đặt Bot', value: `Prefix: \`${cfg.prefix}\` | Welcome: ${cfg.welcomeChannelId ? `<#${cfg.welcomeChannelId}>` : 'Tắt'} | AutoRole: ${cfg.autoRoleId ? `<@&${cfg.autoRoleId}>` : 'Tắt'} | ModLog: ${cfg.modLogChannelId ? `<#${cfg.modLogChannelId}>` : 'Tắt'}`, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    return true;
  }

  if (cmd === '/userinfo' || cmd === '/ui') {
    const targetMember = parts[0] ? await resolveTargetMember(guild, parts[0]) : member;
    if (!targetMember) {
      await reply('❌ Không tìm thấy thành viên đó trong server.');
      return true;
    }
    const targetUser = targetMember.user;
    const gameUser = getUser(targetUser.id, targetMember.displayName || targetUser.username);
    const zoo = getZooStats(gameUser);
    const createdTs = Math.floor((targetUser.createdTimestamp || Date.now()) / 1000);
    const joinedTs = targetMember.joinedTimestamp ? Math.floor(targetMember.joinedTimestamp / 1000) : null;
    const roles = targetMember.roles?.cache
      ? [...targetMember.roles.cache.values()].filter((r) => r.id !== guild.id).map((r) => `<@&${r.id}>`).slice(0, 10)
      : [];
    const warns = ensureGuildWarnings(guild.id, targetUser.id).length;

    const embed = new EmbedBuilder()
      .setColor(0x00b894)
      .setTitle(`👤 HỒ SƠ THÀNH VIÊN: ${targetMember.displayName || targetUser.username}`)
      .setThumbnail(targetUser.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: '🆔 User ID', value: targetUser.id, inline: true },
        { name: '🏷️ Username', value: targetUser.tag || targetUser.username, inline: true },
        { name: '⚠️ Cảnh cáo', value: `${warns} lần`, inline: true },
        { name: '📅 Tạo tài khoản', value: `<t:${createdTs}:D>`, inline: true },
        { name: '📥 Vào server', value: joinedTs ? `<t:${joinedTs}:R>` : 'N/A', inline: true },
        { name: '🎮 Hồ sơ Super Bot', value: `Lv.${gameUser.level} · 💰 ${fmtNum(gameUser.coins + gameUser.bank)} xu · 🐾 ${fmtNum(zoo.count)} thú · ⚔️ ${fmtNum(getTeamPower(gameUser))} CP`, inline: false },
        { name: `🎭 Roles (${roles.length})`, value: roles.length ? roles.join(' ') : '(Không có)', inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    return true;
  }

  // ── 3. Welcome & Goodbye ──
  if (cmd === '/welcome' || cmd === '/goodbye') {
    if (!hasPerm(member, PermissionFlagsBits.ManageGuild)) {
      await reply('⛔ Bạn cần quyền **Manage Server** để cấu hình Welcome/Goodbye.');
      return true;
    }
    const isWel = cmd === '/welcome';
    const chKey = isWel ? 'welcomeChannelId' : 'goodbyeChannelId';
    const msgKey = isWel ? 'welcomeMsg' : 'goodbyeMsg';
    const title = isWel ? 'CHÀO MỪNG (WELCOME)' : 'TẠM BIỆT (GOODBYE)';

    if (!sub) {
      await reply([
        `⚙️ CÀI ĐẶT ${title}:`,
        `• Kênh hiện tại: ${cfg[chKey] ? `<#${cfg[chKey]}>` : '(Chưa bật)'}`,
        `• Nội dung: ${cfg[msgKey]}`,
        '',
        '👉 Lệnh cấu hình:',
        `• \`${cfg.prefix}${isWel ? 'welcome' : 'goodbye'} set #kênh\` — Bật & chọn kênh`,
        `• \`${cfg.prefix}${isWel ? 'welcome' : 'goodbye'} msg <nội dung>\` (biến hỗ trợ: \`{user}\`, \`{username}\`, \`{server}\`, \`{count}\`)`,
        ...(isWel ? [`• \`${cfg.prefix}welcome test\` — Gửi thử thẻ chào mừng ngay`] : []),
        `• \`${cfg.prefix}${isWel ? 'welcome' : 'goodbye'} off\` — Tắt`,
      ].join('\n'));
      return true;
    }
    if (sub === 'off' || sub === 'tat') {
      cfg[chKey] = '';
      saveDb();
      await reply(`⚪ Đã TẮT thông báo ${title}.`);
      return true;
    }
    if (sub === 'set') {
      const chId = extractId(parts[1]) || message.channel.id;
      cfg[chKey] = chId;
      saveDb();
      await reply(`✅ Đã bật ${title} tại kênh <#${chId}>!`);
      return true;
    }
    if (sub === 'msg') {
      const body = parts.slice(1).join(' ').trim();
      if (!body) {
        await reply(`Cách dùng: \`${cfg.prefix}${isWel ? 'welcome' : 'goodbye'} msg Chào mừng {user} đến với {server}!\``);
        return true;
      }
      cfg[msgKey] = body.slice(0, 500);
      saveDb();
      await reply(`✅ Đã cập nhật mẫu tin ${title}:\n${cfg[msgKey]}`);
      return true;
    }
    if (isWel && sub === 'test') {
      await onGuildMemberAdd(member, { dryRunChannel: message.channel });
      return true;
    }
    await reply(`Cách dùng: \`${cfg.prefix}${isWel ? 'welcome' : 'goodbye'} set #kênh | msg <nội dung> | off\``);
    return true;
  }

  // ── 4. Auto-Role & Button Role Panel ──
  if (cmd === '/autorole') {
    if (!hasPerm(member, PermissionFlagsBits.ManageRoles)) {
      await reply('⛔ Bạn cần quyền **Manage Roles** để cấu hình Auto-Role.');
      return true;
    }
    if (!sub) {
      await reply(`🎭 Auto-Role hiện tại: ${cfg.autoRoleId ? `<@&${cfg.autoRoleId}>` : '(Đang tắt)'}\n👉 Dùng: \`${cfg.prefix}autorole set @Role\` hoặc \`${cfg.prefix}autorole off\``);
      return true;
    }
    if (sub === 'off' || sub === 'tat') {
      cfg.autoRoleId = '';
      saveDb();
      await reply('⚪ Đã TẮT Auto-Role.');
      return true;
    }
    const roleId = extractId(sub === 'set' ? parts[1] : parts[0]);
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    if (!role) {
      await reply(`❌ Hãy tag đúng một Role hợp lệ! Ví dụ: \`${cfg.prefix}autorole set @Member\``);
      return true;
    }
    cfg.autoRoleId = role.id;
    saveDb();
    await reply(`✅ Đã bật **Auto-Role**: thành viên mới vào server sẽ tự nhận <@&${role.id}>!\n*(Lưu ý: kéo Role của Bot lên cao hơn Role này trong Server Settings → Roles!)*`);
    return true;
  }

  if (cmd === '/rolepanel') {
    if (!hasPerm(member, PermissionFlagsBits.ManageRoles)) {
      await reply('⛔ Bạn cần quyền **Manage Roles** để tạo bảng chọn Role bằng nút bấm.');
      return true;
    }
    const segs = arg.split('|').map((s) => s.trim()).filter(Boolean);
    if (segs.length < 2) {
      await reply(`Cách dùng: \`${cfg.prefix}rolepanel Chọn Role của bạn | @Game | @Anime | @Code\` (tối đa 5 Role)`);
      return true;
    }
    const title = segs[0].slice(0, 120);
    const roles = [];
    for (const seg of segs.slice(1, 6)) {
      const rid = extractId(seg);
      const r = rid ? guild.roles.cache.get(rid) : null;
      if (r) roles.push(r);
    }
    if (!roles.length) {
      await reply('❌ Không tìm thấy Role hợp lệ nào (hãy @tag từng Role sau dấu `|`).');
      return true;
    }

    const embed = new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle(`🎭 ${title}`)
      .setDescription(
        roles.map((r) => `• <@&${r.id}>`).join('\n') +
        '\n\n👉 Bấm nút bên dưới để **nhận hoặc gỡ** Role ngay lập tức!'
      )
      .setTimestamp();
    const row = new ActionRowBuilder().addComponents(
      roles.map((r) =>
        new ButtonBuilder()
          .setCustomId(`role_toggle:${r.id}`)
          .setLabel(r.name.slice(0, 60))
          .setStyle(ButtonStyle.Secondary)
      )
    );
    await message.channel.send({ embeds: [embed], components: [row] });
    await reply('✅ Đã đăng bảng chọn Role bằng nút bấm!');
    return true;
  }

  // ── 5. ModLog ──
  if (cmd === '/modlog') {
    if (!hasPerm(member, PermissionFlagsBits.ManageGuild)) {
      await reply('⛔ Bạn cần quyền **Manage Server** để bật ModLog.');
      return true;
    }
    if (!sub) {
      await reply(`📜 Kênh Nhật ký ModLog hiện tại: ${cfg.modLogChannelId ? `<#${cfg.modLogChannelId}>` : '(Đang tắt)'}\n👉 Dùng: \`${cfg.prefix}modlog set #kênh\` hoặc \`${cfg.prefix}modlog off\``);
      return true;
    }
    if (sub === 'off' || sub === 'tat') {
      cfg.modLogChannelId = '';
      saveDb();
      await reply('⚪ Đã TẮT Nhật ký ModLog.');
      return true;
    }
    const chId = extractId(sub === 'set' ? parts[1] : parts[0]) || message.channel.id;
    cfg.modLogChannelId = chId;
    saveDb();
    await reply(`✅ Đã bật **Nhật ký Server (ModLog)** tại <#${chId}>! Bot sẽ tự ghi lại Kick/Ban/Mute/Warn, thành viên ra/vào & tin nhắn bị xóa.`);
    return true;
  }

  // ── 6. Ticket System (Nút bấm + Transcript) ──
  if (cmd === '/ticket') {
    if (sub === 'close' || sub === 'dong') {
      if (!String(message.channel.name || '').startsWith('ticket-')) {
        await reply('❌ Lệnh này chỉ dùng bên trong kênh Ticket (`ticket-...`).');
        return true;
      }
      await closeTicketChannel(message.channel, member);
      return true;
    }
    if (!hasPerm(member, PermissionFlagsBits.ManageChannels)) {
      await reply('⛔ Bạn cần quyền **Manage Channels** để thiết lập hệ thống Ticket.');
      return true;
    }
    if (sub === 'setup' || !sub) {
      let targetCh = message.channel;
      let titleParts = parts.slice(sub === 'setup' ? 1 : 0);
      if (titleParts[0] && /^<#\d+>$/.test(titleParts[0])) {
        const chId = extractId(titleParts.shift());
        targetCh = guild.channels.cache.get(chId) || message.channel;
      }
      const title = titleParts.join(' ').trim() || 'HỖ TRỢ THÀNH VIÊN (TICKET)';
      if (targetCh.parentId) {
        cfg.ticketCategoryId = targetCh.parentId;
        saveDb();
      }
      const embed = new EmbedBuilder()
        .setColor(0x3498db)
        .setTitle(`🎫 ${title}`)
        .setDescription('Cần hỗ trợ, báo lỗi hoặc liên hệ Admin?\n👉 Bấm nút **🎫 Tạo Ticket** bên dưới để mở kênh riêng tư với ban quản trị!')
        .setTimestamp();
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket_open')
          .setLabel('🎫 Tạo Ticket Hỗ Trợ')
          .setStyle(ButtonStyle.Primary)
      );
      await targetCh.send({ embeds: [embed], components: [row] });
      if (targetCh.id !== message.channel.id) {
        await reply(`✅ Đã tạo bảng Ticket tại <#${targetCh.id}>!`);
      }
      return true;
    }
    await reply(`Cách dùng Ticket:\n• \`${cfg.prefix}ticket setup [#kênh] [Tiêu đề]\`\n• \`${cfg.prefix}ticket close\` (trong kênh ticket)`);
    return true;
  }

  // ── 7. Moderation Actions: Kick, Ban, Unban, Mute, Unmute, Warn, Clear, Slowmode, Lock/Unlock ──
  if (cmd === '/kick') {
    if (!hasPerm(member, PermissionFlagsBits.KickMembers)) {
      await reply('⛔ Bạn cần quyền **Kick Members** để sử dụng lệnh này.');
      return true;
    }
    const target = await resolveTargetMember(guild, parts[0]);
    if (!target) {
      await reply(`Cách dùng: \`${cfg.prefix}kick @user [lý do]\``);
      return true;
    }
    if (!target.kickable) {
      await reply('❌ Bot không thể kick người này (Role của họ cao hơn hoặc bằng Bot).');
      return true;
    }
    const reason = parts.slice(1).join(' ').trim() || 'Không nêu lý do';
    await target.kick(`${reason} (bởi ${member.user.username})`);
    const embed = new EmbedBuilder()
      .setColor(0xe67e22)
      .setTitle('👢 ĐÃ KICK THÀNH VIÊN')
      .addFields(
        { name: 'Người bị kick', value: `${target.user.tag || target.user.username} (${target.id})`, inline: true },
        { name: 'Quản trị viên', value: `<@${member.id}>`, inline: true },
        { name: 'Lý do', value: reason, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    await sendModLog(guild, embed);
    return true;
  }

  if (cmd === '/ban') {
    if (!hasPerm(member, PermissionFlagsBits.BanMembers)) {
      await reply('⛔ Bạn cần quyền **Ban Members** để sử dụng lệnh này.');
      return true;
    }
    const targetId = extractId(parts[0]);
    if (!targetId) {
      await reply(`Cách dùng: \`${cfg.prefix}ban @user [lý do]\``);
      return true;
    }
    const target = await resolveTargetMember(guild, targetId);
    if (target && !target.bannable) {
      await reply('❌ Bot không thể ban người này (Role của họ cao hơn hoặc bằng Bot).');
      return true;
    }
    const reason = parts.slice(1).join(' ').trim() || 'Không nêu lý do';
    await guild.members.ban(targetId, { reason: `${reason} (bởi ${member.user.username})` });
    const embed = new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle('🔨 ĐÃ BAN THÀNH VIÊN')
      .addFields(
        { name: 'Người bị ban', value: target ? `${target.user.tag || target.user.username} (${targetId})` : targetId, inline: true },
        { name: 'Quản trị viên', value: `<@${member.id}>`, inline: true },
        { name: 'Lý do', value: reason, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    await sendModLog(guild, embed);
    return true;
  }

  if (cmd === '/unban') {
    if (!hasPerm(member, PermissionFlagsBits.BanMembers)) {
      await reply('⛔ Bạn cần quyền **Ban Members** để gỡ ban.');
      return true;
    }
    const targetId = extractId(parts[0]);
    if (!targetId) {
      await reply(`Cách dùng: \`${cfg.prefix}unban <User ID> [lý do]\``);
      return true;
    }
    const reason = parts.slice(1).join(' ').trim() || 'Gỡ ban';
    await guild.members.unban(targetId, `${reason} (bởi ${member.user.username})`);
    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('🔓 ĐÃ GỠ BAN THÀNH VIÊN')
      .addFields(
        { name: 'User ID', value: targetId, inline: true },
        { name: 'Quản trị viên', value: `<@${member.id}>`, inline: true },
        { name: 'Lý do', value: reason, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    await sendModLog(guild, embed);
    return true;
  }

  if (cmd === '/mute' || cmd === '/timeout') {
    if (!hasPerm(member, PermissionFlagsBits.ModerateMembers)) {
      await reply('⛔ Bạn cần quyền **Moderate Members (Timeout)** để cấm chat.');
      return true;
    }
    const target = await resolveTargetMember(guild, parts[0]);
    const durMs = parseDurationMs(parts[1] || '10m');
    if (!target || !durMs || durMs > 28 * 86400 * 1000) {
      await reply(`Cách dùng: \`${cfg.prefix}mute @user <thời gian: 10m|1h|1d> [lý do]\` (tối đa 28d)`);
      return true;
    }
    if (!target.moderatable) {
      await reply('❌ Bot không thể mute người này (Role của họ cao hơn hoặc bằng Bot).');
      return true;
    }
    const reason = parts.slice(2).join(' ').trim() || 'Không nêu lý do';
    await target.timeout(durMs, `${reason} (bởi ${member.user.username})`);
    const embed = new EmbedBuilder()
      .setColor(0xf39c12)
      .setTitle('🔇 ĐÃ MUTE (TIMEOUT) THÀNH VIÊN')
      .addFields(
        { name: 'Thành viên', value: `<@${target.id}>`, inline: true },
        { name: 'Thời lượng', value: formatDuration(durMs), inline: true },
        { name: 'Quản trị viên', value: `<@${member.id}>`, inline: true },
        { name: 'Lý do', value: reason, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    await sendModLog(guild, embed);
    return true;
  }

  if (cmd === '/unmute') {
    if (!hasPerm(member, PermissionFlagsBits.ModerateMembers)) {
      await reply('⛔ Bạn cần quyền **Moderate Members** để gỡ mute.');
      return true;
    }
    const target = await resolveTargetMember(guild, parts[0]);
    if (!target) {
      await reply(`Cách dùng: \`${cfg.prefix}unmute @user\``);
      return true;
    }
    await target.timeout(null, `Gỡ mute bởi ${member.user.username}`);
    await reply(`🔊 Đã gỡ mute (timeout) cho <@${target.id}>!`);
    return true;
  }

  if (cmd === '/warn') {
    if (!hasPerm(member, PermissionFlagsBits.ModerateMembers)) {
      await reply('⛔ Bạn cần quyền **Moderate Members** để cảnh cáo.');
      return true;
    }
    const target = await resolveTargetMember(guild, parts[0]);
    const reason = parts.slice(1).join(' ').trim();
    if (!target || !reason) {
      await reply(`Cách dùng: \`${cfg.prefix}warn @user <lý do cảnh cáo>\``);
      return true;
    }
    const list = ensureGuildWarnings(guild.id, target.id);
    list.push({ reason, by: member.user.username, ts: Date.now() });
    saveDb();
    const embed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setTitle(`⚠️ CẢNH CÁO THÀNH VIÊN (Lần #${list.length})`)
      .addFields(
        { name: 'Thành viên', value: `<@${target.id}>`, inline: true },
        { name: 'Quản trị viên', value: `<@${member.id}>`, inline: true },
        { name: 'Lý do', value: reason, inline: false }
      )
      .setTimestamp();
    await reply({ embeds: [embed] });
    await sendModLog(guild, embed);
    return true;
  }

  if (cmd === '/warnings') {
    const target = parts[0] ? await resolveTargetMember(guild, parts[0]) : member;
    if (!target) {
      await reply('❌ Không tìm thấy thành viên đó.');
      return true;
    }
    const list = ensureGuildWarnings(guild.id, target.id);
    if (!list.length) {
      await reply(`✅ <@${target.id}> chưa có cảnh cáo nào trong server này.`);
      return true;
    }
    const lines = list.map((w, i) => `${i + 1}. **${w.reason}** — bởi ${w.by} (<t:${Math.floor(w.ts / 1000)}:R>)`);
    await reply(`⚠️ LỊCH SỬ CẢNH CÁO CỦA <@${target.id}> (${list.length} lần):\n${lines.join('\n')}`);
    return true;
  }

  if (cmd === '/clearwarn') {
    if (!hasPerm(member, PermissionFlagsBits.ModerateMembers)) {
      await reply('⛔ Bạn cần quyền **Moderate Members** để xóa cảnh cáo.');
      return true;
    }
    const target = await resolveTargetMember(guild, parts[0]);
    if (!target) {
      await reply(`Cách dùng: \`${cfg.prefix}clearwarn @user\``);
      return true;
    }
    if (db.warnings?.[guild.id]?.[target.id]) {
      delete db.warnings[guild.id][target.id];
      saveDb();
    }
    await reply(`🧹 Đã xóa sạch lịch sử cảnh cáo của <@${target.id}>!`);
    return true;
  }

  if (cmd === '/clear' || cmd === '/purge') {
    if (!hasPerm(member, PermissionFlagsBits.ManageMessages)) {
      await reply('⛔ Bạn cần quyền **Manage Messages** để xóa tin nhắn hàng loạt.');
      return true;
    }
    const count = parseInt(parts[0], 10);
    if (!count || count < 1 || count > 100) {
      await reply(`Cách dùng: \`${cfg.prefix}clear <1-100>\``);
      return true;
    }
    const deleted = await message.channel.bulkDelete(Math.min(100, count), true);
    const note = await message.channel.send(`🧹 Đã xóa **${deleted.size}** tin nhắn (bởi <@${member.id}>).`);
    const t = setTimeout(() => note.delete().catch(() => {}), 5000);
    if (typeof t.unref === 'function') t.unref();
    return true;
  }

  if (cmd === '/slowmode') {
    if (!hasPerm(member, PermissionFlagsBits.ManageChannels)) {
      await reply('⛔ Bạn cần quyền **Manage Channels** để chỉnh slowmode.');
      return true;
    }
    const secs = parseInt(parts[0], 10);
    if (Number.isNaN(secs) || secs < 0 || secs > 21600) {
      await reply(`Cách dùng: \`${cfg.prefix}slowmode <0-21600>\` (giây, nhập 0 để tắt).`);
      return true;
    }
    await message.channel.setRateLimitPerUser(secs, `Slowmode bởi ${member.user.username}`);
    await reply(secs === 0 ? '🐇 Đã TẮT chế độ chậm (slowmode) cho kênh này!' : `🐢 Đã bật chế độ chậm: **${secs} giây/tin nhắn** cho <#${message.channel.id}>.`);
    return true;
  }

  if (cmd === '/lock' || cmd === '/unlock') {
    if (!hasPerm(member, PermissionFlagsBits.ManageChannels)) {
      await reply('⛔ Bạn cần quyền **Manage Channels** để khóa/mở kênh.');
      return true;
    }
    const locking = cmd === '/lock';
    await message.channel.permissionOverwrites.edit(guild.roles.everyone, {
      SendMessages: locking ? false : null,
    });
    const reason = arg.trim();
    await reply(locking
      ? `🔒 Đã **KHÓA** chat tại <#${message.channel.id}>${reason ? ` — Lý do: ${reason}` : ''}!`
      : `🔓 Đã **MỞ KHÓA** chat tại <#${message.channel.id}>!`);
    return true;
  }

  return false;
}

async function closeTicketChannel(channel, member) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket_transcript').setLabel('📜 Xuất Transcript').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ticket_delete').setLabel('🗑️ Xóa Kênh Ticket').setStyle(ButtonStyle.Danger)
  );
  await channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(0xe67e22)
        .setTitle('🔒 TICKET ĐÃ ĐÓNG')
        .setDescription(`Ticket được đóng bởi <@${member.id}>.\n👉 Bấm **📜 Xuất Transcript** để lưu lịch sử chat ra file \`.txt\`, hoặc **🗑️ Xóa Kênh Ticket** để dọn kênh!`)
        .setTimestamp(),
    ],
    components: [row],
  });
}

async function handleModButton(interaction) {
  const id = interaction.customId || '';

  // 1. Nút chọn Role (Button Role Panel)
  if (id.startsWith('role_toggle:')) {
    const roleId = id.slice('role_toggle:'.length);
    const role = interaction.guild?.roles.cache.get(roleId);
    if (!role) {
      await interaction.reply({ content: '❌ Role này không còn tồn tại.', ephemeral: true });
      return true;
    }
    const has = interaction.member.roles.cache.has(roleId);
    try {
      if (has) {
        await interaction.member.roles.remove(role);
        await interaction.reply({ content: `➖ Đã gỡ Role <@&${roleId}>!`, ephemeral: true });
      } else {
        await interaction.member.roles.add(role);
        await interaction.reply({ content: `✅ Đã nhận Role <@&${roleId}>!`, ephemeral: true });
      }
    } catch (err) {
      await interaction.reply({ content: `❌ Bot thiếu quyền gán Role này (${err.message}). Hãy kéo Role Bot lên cao hơn!`, ephemeral: true });
    }
    return true;
  }

  // 2. Mở Ticket mới
  if (id === 'ticket_open') {
    const guild = interaction.guild;
    const cfg = getGuildCfg(guild.id);
    cfg.ticketCounter = (cfg.ticketCounter || 0) + 1;
    saveDb();

    const safeName = (interaction.user.username || 'user').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || 'user';
    const chName = `ticket-${safeName}-${cfg.ticketCounter}`;
    try {
      const ch = await guild.channels.create({
        name: chName,
        type: ChannelType.GuildText,
        parent: cfg.ticketCategoryId || undefined,
        permissionOverwrites: [
          { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          {
            id: interaction.user.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
          },
          {
            id: interaction.client.user.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels],
          },
        ],
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close').setLabel('🔒 Đóng Ticket').setStyle(ButtonStyle.Danger)
      );
      await ch.send({
        content: `👋 Xin chào <@${interaction.user.id}>!`,
        embeds: [
          new EmbedBuilder()
            .setColor(0x2ecc71)
            .setTitle(`🎫 TICKET #${cfg.ticketCounter}`)
            .setDescription('Hãy trình bày vấn đề của bạn tại đây. Ban quản trị sẽ hỗ trợ sớm nhất!\nKhi hoàn tất, bấm nút **🔒 Đóng Ticket** bên dưới.')
            .setTimestamp(),
        ],
        components: [row],
      });
      await interaction.reply({ content: `✅ Đã tạo kênh hỗ trợ riêng cho bạn tại <#${ch.id}>!`, ephemeral: true });
    } catch (err) {
      await interaction.reply({ content: `❌ Không tạo được kênh Ticket (${err.message}). Hãy cấp quyền Manage Channels cho Bot!`, ephemeral: true });
    }
    return true;
  }

  if (id === 'ticket_close') {
    await interaction.deferUpdate();
    await closeTicketChannel(interaction.channel, interaction.member);
    return true;
  }

  if (id === 'ticket_transcript') {
    await interaction.deferReply();
    const msgs = await interaction.channel.messages.fetch({ limit: 100 });
    const lines = [...msgs.values()]
      .reverse()
      .map((m) => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author?.tag || 'User'}: ${m.content || '(embed/file)'}`);
    const buf = Buffer.from(lines.join('\n') || '(Trống)', 'utf8');
    const file = new AttachmentBuilder(buf, { name: `${interaction.channel.name}-transcript.txt` });
    await interaction.editReply({ content: '📜 Đã xuất lịch sử hội thoại Ticket:', files: [file] });
    return true;
  }

  if (id === 'ticket_delete') {
    await interaction.reply({ content: '🗑️ Đang xóa kênh Ticket sau 3 giây...' });
    setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
    return true;
  }

  return false;
}

async function onGuildMemberAdd(member, opts = {}) {
  const guild = member.guild;
  if (!guild) return;
  const cfg = getGuildCfg(guild.id);

  // Auto-Role (bỏ qua khi test)
  if (!opts.dryRunChannel && cfg.autoRoleId) {
    try {
      const role = guild.roles.cache.get(cfg.autoRoleId);
      if (role) await member.roles.add(role);
    } catch (err) {
      console.error('[AutoRole] Loi cap role:', err.message);
    }
  }

  const targetCh = opts.dryRunChannel || (cfg.welcomeChannelId ? guild.channels.cache.get(cfg.welcomeChannelId) : null);
  if (targetCh && typeof targetCh.send === 'function') {
    const text = formatTemplate(cfg.welcomeMsg, member);
    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle(`🎉 CHÀO MỪNG ĐẾN VỚI ${guild.name}!`)
      .setDescription(text)
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `Thành viên thứ #${guild.memberCount || 0} · ${member.user.username || ''}` })
      .setTimestamp();
    await targetCh.send({ content: `<@${member.id}>`, embeds: [embed] }).catch(() => {});
  }

  if (!opts.dryRunChannel) {
    await sendModLog(
      guild,
      new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('📥 THÀNH VIÊN MỚI GIA NHẬP')
        .setDescription(`<@${member.id}> (${member.user.tag || member.user.username})`)
        .setTimestamp()
    );
  }
}

async function onGuildMemberRemove(member) {
  const guild = member.guild;
  if (!guild) return;
  const cfg = getGuildCfg(guild.id);

  if (cfg.goodbyeChannelId) {
    const ch = guild.channels.cache.get(cfg.goodbyeChannelId);
    if (ch && typeof ch.send === 'function') {
      const embed = new EmbedBuilder()
        .setColor(0x95a5a6)
        .setTitle('👋 THÀNH VIÊN RỜI SERVER')
        .setDescription(formatTemplate(cfg.goodbyeMsg, member))
        .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
        .setTimestamp();
      await ch.send({ embeds: [embed] }).catch(() => {});
    }
  }

  await sendModLog(
    guild,
    new EmbedBuilder()
      .setColor(0x95a5a6)
      .setTitle('📤 THÀNH VIÊN ĐÃ RỜI SERVER')
      .setDescription(`${member.user?.tag || member.user?.username || member.id}`)
      .setTimestamp()
  );
}

async function onMessageDelete(message) {
  if (!message || !message.guild || message.author?.bot || !message.content) return;
  await sendModLog(
    message.guild,
    new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle('🗑️ TIN NHẮN ĐÃ BỊ XÓA')
      .addFields(
        { name: 'Tác giả', value: message.author ? `<@${message.author.id}>` : 'Không rõ', inline: true },
        { name: 'Kênh', value: `<#${message.channel.id}>`, inline: true },
        { name: 'Nội dung', value: message.content.slice(0, 900), inline: false }
      )
      .setTimestamp()
  );
}

module.exports = {
  handleDiscordMod,
  handleModButton,
  onGuildMemberAdd,
  onGuildMemberRemove,
  onMessageDelete,
};
