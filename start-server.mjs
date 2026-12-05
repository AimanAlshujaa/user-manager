import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt, randomUUID } from 'node:crypto';
import { createDefaultTemplateLayout, DEFAULT_QR_URL_TEMPLATE, resolveReportDateRange } from './lib/MariaDBRadiusStore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_TEMPLATES_DIR = path.join(__dirname, 'uploads', 'templates');
fs.mkdirSync(UPLOADS_TEMPLATES_DIR, { recursive: true });
const QRCODE_JS_PATH = path.join(__dirname, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js');

let dbStore = null;
try {
  const { MariaDBRadiusStore } = await import('./lib/MariaDBRadiusStore.mjs');
  const candidate = new MariaDBRadiusStore();
  await candidate.testConnection();
  dbStore = candidate;
  console.log('✅ نجح الاتصال بقاعدة بيانات MariaDB (FreeRADIUS Live DB)');
} catch (err) {
  console.log('ℹ️ يعمل النظام حالياً بالوضع التجريبي المحلي (Local Memory Store). عند تثبيت MariaDB وتشغيلها على سيرفر أوبونتو سيتصل بها تلقائياً.');
}

const CHARSETS = {
  NUMERIC: '0123456789',
  ALPHANUMERIC_UPPER: '23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
  ALPHANUMERIC_MIXED: '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ',
};

function randomCode(len, alphabet) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[randomInt(0, alphabet.length)];
  }
  return out;
}

const MODEM_AP_LIST = [
  { ip: '192.168.10.11', name: 'Modem-Main-Fiber1' },
  { ip: '192.168.10.12', name: 'AP-Tower-North' },
  { ip: '192.168.10.14', name: 'Modem-VDSL-Line2' },
  { ip: '192.168.10.18', name: 'AP-East-Cafe' },
  { ip: '192.168.10.22', name: 'AP-Market-Sector3' },
];

class RadiusEngine {
  constructor() {
    this.seq = 100;
    this.radcheck = [];
    this.radreply = [];
    this.radusergroup = [];
    this.radgroupreply = [];
    this.radgroupcheck = [];
    this.radacct = []; // Active sessions (acctstoptime === null)
    this.radacct_history = []; // Past & active sessions per card
    this.radacct_archive = []; // Archived sessions after reset
    this.nas = [];
    this.profiles_meta = [];
    this.resellers = [];
    this.voucher_batches = [];
    this.voucher_cards = [];
    this.voucher_cards_archive = [];
    this.voucher_templates = [];
    this.reseller_transactions = [];
    this.seed();
  }

  nextId() {
    return ++this.seq;
  }

  seed() {
    this.nas = [
      {
        id: 1,
        nasname: '10.10.0.1',
        shortname: 'MikroTik-CCR2004-Main',
        type: 'other',
        secret: 'RadSecret2026!',
        description: 'الراوتر الرئيسي - برج النور (UDP 3799 CoA Enabled)',
      },
      {
        id: 2,
        nasname: '10.10.0.2',
        shortname: 'MikroTik-RB4011-East',
        type: 'other',
        secret: 'RadSecret2026!',
        description: 'فرع الحي الشرقي - هوت سبوت كافيهات',
      },
    ];

    this.resellers = [
      {
        id: 1,
        name: 'المدير العام للنظام (admin)',
        username: 'admin',
        role: 'SUPER_ADMIN',
        phone: '0501112222',
        balance: 50000,
        credit_limit: 100000,
        is_active: 1,
        created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      },
      {
        id: 2,
        name: 'مكتب الواحة للاتصالات (موزع معتمد)',
        username: 'waha_agent',
        role: 'RESELLER',
        phone: '0553334444',
        balance: 35000.0,
        credit_limit: 10000.0,
        is_active: 1,
        created_at: new Date(Date.now() - 86400000 * 14).toISOString(),
      },
      {
        id: 3,
        name: 'سوبر ماركت النخيل - نقطة بيع',
        username: 'nakheel_pos',
        role: 'RESELLER',
        phone: '0567778888',
        balance: 18000.0,
        credit_limit: 5000.0,
        is_active: 1,
        created_at: new Date(Date.now() - 86400000 * 7).toISOString(),
      },
    ];

    const initialProfiles = [
      {
        name: '500R',
        displayName: 'باقة يومية سريعة (500R - 2M)',
        price: 450,
        costPrice: 350,
        speedLimit: '2M/2M',
        timeLimit: 259200, // 3 days in seconds
        dataLimitMb: 1726,
        validityDays: 3,
        simultaneousUse: 1,
        portLimit: 1,
      },
      {
        name: '1000R',
        displayName: 'باقة أسبوعية بلس (1000R - 4M)',
        price: 900,
        costPrice: 750,
        speedLimit: '4M/4M',
        timeLimit: 604800,
        dataLimitMb: 5120,
        validityDays: 7,
        simultaneousUse: 1,
        portLimit: 1,
      },
      {
        name: '2500R_VIP',
        displayName: 'باقة شهرية VIP مفتوحة (8M)',
        price: 2500,
        costPrice: 2000,
        speedLimit: '8M/8M',
        timeLimit: 2592000,
        dataLimitMb: 25600,
        validityDays: 30,
        simultaneousUse: 2,
        portLimit: 2,
      },
      {
        name: '200R_2H',
        displayName: 'كرت استراحة ساعتين (10M)',
        price: 200,
        costPrice: 150,
        speedLimit: '10M/10M',
        timeLimit: 7200,
        dataLimitMb: 1024,
        validityDays: 1,
        simultaneousUse: 1,
        portLimit: 1,
      },
    ];

    for (const p of initialProfiles) {
      this.createProfile(p);
    }

    this.voucher_templates.push({
      id: 1,
      name: 'القالب الافتراضي المرن (بدون خلفية)',
      mode: 'CLASSIC_CARD',
      image_path: null,
      image_width: null,
      image_height: null,
      layout: createDefaultTemplateLayout('CLASSIC_CARD'),
      default_profile_id: null,
      profile_display_name: null,
      reseller_id: null,
      reseller_name: null,
      is_default: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const adminActor = { id: 1, username: 'admin', role: 'SUPER_ADMIN' };
    const resellerActor = { id: 2, username: 'waha_agent', role: 'RESELLER' };

    this.generateBatch(
      {
        profileId: this.profiles_meta[0].id,
        quantity: 40,
        voucherType: 'PIN_ONLY',
        prefix: '77',
        codeLength: 8,
        charsetType: 'NUMERIC',
        notes: 'دفعة افتتاحية للفرع الرئيسي',
      },
      adminActor
    );

    this.generateBatch(
      {
        profileId: this.profiles_meta[1].id,
        quantity: 20,
        voucherType: 'USER_PASS',
        prefix: '52',
        codeLength: 6,
        charsetType: 'ALPHANUMERIC_MIXED',
        notes: 'دفعة مكتب الواحة الأسبوعية',
      },
      resellerActor
    );

    // Seed active, expired (by time / validity / data), and disabled cards + sessions with Real Modem/AP IP
    const sampleCards = this.voucher_cards.slice(0, 13);
    sampleCards.forEach((card, idx) => {
      const modem = MODEM_AP_LIST[idx % MODEM_AP_LIST.length];
      const mac = `7A:C7:B1:E0:0${idx}:D${idx}`;
      const clientIp = `10.1.234.${10 + idx}`;
      const upBytes = (idx + 1) * 18 * 1024 * 1024 + randomInt(100000, 2000000);
      const downBytes = (idx + 1) * 110 * 1024 * 1024 + randomInt(500000, 10000000);
      const usedSecs = (idx + 1) * 3650 + randomInt(60, 600);

      if (idx < 7) {
        card.status = 'ACTIVE';
        card.first_used_at = new Date(Date.now() - usedSecs * 1000).toISOString();
        card.expires_at = new Date(Date.now() + (card.validity_days || 3) * 86400000).toISOString();
        card.bound_mac = mac;
        card.last_ip = clientIp;
        card.last_mac = mac;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        card.used_upload_bytes = upBytes;
        card.used_download_bytes = downBytes;
        card.used_uptime_seconds = usedSecs;

        // Add historical closed session + current live session
        const pastSession = {
          radacctid: this.nextId(),
          acctsessionid: `79f00${idx}a`,
          acctuniqueid: `u_hist_${this.nextId()}`,
          username: card.username,
          nasipaddress: idx % 2 === 0 ? '10.10.0.1' : '10.10.0.2',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: new Date(Date.now() - (usedSecs + 7200) * 1000).toISOString(),
          acctstoptime: new Date(Date.now() - (usedSecs + 3600) * 1000).toISOString(),
          acctsessiontime: 3600,
          acctinputoctets: Math.floor(upBytes * 0.35),
          acctoutputoctets: Math.floor(downBytes * 0.35),
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: 'User-Request',
        };
        this.radacct_history.push(pastSession);

        const liveSession = {
          radacctid: this.nextId(),
          acctsessionid: `80a001c${idx + 1}`,
          acctuniqueid: `u_${this.nextId()}`,
          username: card.username,
          nasipaddress: idx % 2 === 0 ? '10.10.0.1' : '10.10.0.2',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: new Date(Date.now() - usedSecs * 1000).toISOString(),
          acctstoptime: null,
          acctupdatetime: new Date().toISOString(),
          acctsessiontime: usedSecs,
          acctinputoctets: upBytes,
          acctoutputoctets: downBytes,
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: null,
        };
        this.radacct.push(liveSession);
        this.radacct_history.push(liveSession);
      } else if (idx === 7) {
        // Expired by TIME (hours) — even with raw status still 'UNUSED' like FreeRADIUS
        card.status = 'UNUSED';
        card.first_used_at = new Date(Date.now() - 86400000).toISOString();
        card.expires_at = new Date(Date.now() + 86400000 * 2).toISOString();
        card.bound_mac = mac;
        card.last_ip = clientIp;
        card.last_mac = mac;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        card.used_upload_bytes = 10 * 1024 * 1024;
        card.used_download_bytes = 90 * 1024 * 1024;
        card.used_uptime_seconds = 86400 * 3;

        this.radacct_history.push({
          radacctid: this.nextId(),
          acctsessionid: `70e00${idx}`,
          acctuniqueid: `u_exp_${this.nextId()}`,
          username: card.username,
          nasipaddress: '10.10.0.1',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: card.first_used_at,
          acctstoptime: new Date(Date.now() - 3600000).toISOString(),
          acctsessiontime: card.used_uptime_seconds,
          acctinputoctets: card.used_upload_bytes,
          acctoutputoctets: card.used_download_bytes,
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: 'Session-Timeout',
        });
      } else if (idx === 8) {
        // Expired by VALIDITY (days)
        card.status = 'UNUSED';
        card.first_used_at = new Date(Date.now() - 86400000 * 5).toISOString();
        card.expires_at = new Date(Date.now() - 86400000 * 2).toISOString();
        card.bound_mac = mac;
        card.last_ip = clientIp;
        card.last_mac = mac;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        card.used_upload_bytes = 20 * 1024 * 1024;
        card.used_download_bytes = 180 * 1024 * 1024;
        card.used_uptime_seconds = 7200;

        this.radacct_history.push({
          radacctid: this.nextId(),
          acctsessionid: `70e00${idx}`,
          acctuniqueid: `u_exp_${this.nextId()}`,
          username: card.username,
          nasipaddress: '10.10.0.1',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: card.first_used_at,
          acctstoptime: card.expires_at,
          acctsessiontime: card.used_uptime_seconds,
          acctinputoctets: card.used_upload_bytes,
          acctoutputoctets: card.used_download_bytes,
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: 'Session-Timeout',
        });
      } else if (idx === 9) {
        // Expired by DATA quota BEFORE validity window ended (tests exclusive primary reason: DATA, not double-counted in VALIDITY)
        card.status = 'UNUSED';
        card.first_used_at = new Date(Date.now() - 86400000 * 5).toISOString();
        card.expires_at = new Date(Date.now() - 86400000).toISOString();
        card.bound_mac = mac;
        card.last_ip = clientIp;
        card.last_mac = mac;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        card.used_upload_bytes = 210 * 1024 * 1024;
        card.used_download_bytes = 1520 * 1024 * 1024;
        card.used_uptime_seconds = 14400;

        this.radacct_history.push({
          radacctid: this.nextId(),
          acctsessionid: `70e00${idx}`,
          acctuniqueid: `u_exp_${this.nextId()}`,
          username: card.username,
          nasipaddress: '10.10.0.1',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: card.first_used_at,
          acctstoptime: new Date(Date.now() - 86400000 * 3).toISOString(),
          acctsessiontime: card.used_uptime_seconds,
          acctinputoctets: card.used_upload_bytes,
          acctoutputoctets: card.used_download_bytes,
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: 'Mikrotik-Total-Limit',
        });
      } else if (idx < 12) {
        card.status = 'DISABLED';
        card.is_disabled = true;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        this.radcheck.push({
          id: this.nextId(),
          username: card.username,
          attribute: 'Auth-Type',
          op: ':=',
          value: 'Reject',
        });
      } else {
        // Used previously but currently offline (ACTIVE detected from radacct_history)
        card.status = 'UNUSED';
        card.bound_mac = mac;
        card.last_ip = clientIp;
        card.last_mac = mac;
        card.modem_ip = modem.ip;
        card.modem_name = modem.name;
        card.used_upload_bytes = 15 * 1024 * 1024;
        card.used_download_bytes = 85 * 1024 * 1024;
        card.used_uptime_seconds = 1800;

        this.radacct_history.push({
          radacctid: this.nextId(),
          acctsessionid: `70a00${idx}`,
          acctuniqueid: `u_act_${this.nextId()}`,
          username: card.username,
          nasipaddress: '10.10.0.1',
          modem_ip: modem.ip,
          modem_name: modem.name,
          nasportid: modem.name,
          acctstarttime: new Date(Date.now() - 7200000).toISOString(),
          acctstoptime: new Date(Date.now() - 5400000).toISOString(),
          acctsessiontime: 1800,
          acctinputoctets: card.used_upload_bytes,
          acctoutputoctets: card.used_download_bytes,
          calledstationid: modem.name,
          callingstationid: mac,
          framedipaddress: clientIp,
          acctterminatecause: 'User-Request',
        });
      }
    });

    // Also make one active session belong to reseller #2 (`waha_agent`)
    const resellerCard = this.voucher_cards.find((c) => c.reseller_id === 2);
    if (resellerCard) {
      const modem = MODEM_AP_LIST[3];
      resellerCard.status = 'ACTIVE';
      resellerCard.first_used_at = new Date(Date.now() - 21852 * 1000).toISOString();
      resellerCard.expires_at = new Date(Date.now() + 86400000 * 2).toISOString();
      resellerCard.bound_mac = '7A:C7:B1:E0:05:D4';
      resellerCard.last_ip = '10.1.234.3';
      resellerCard.last_mac = '7A:C7:B1:E0:05:D4';
      resellerCard.modem_ip = modem.ip;
      resellerCard.modem_name = modem.name;
      resellerCard.used_upload_bytes = Math.floor(113.1 * 1024 * 1024);
      resellerCard.used_download_bytes = Math.floor(988.1 * 1024 * 1024);
      resellerCard.used_uptime_seconds = 6 * 3600 + 4 * 60 + 12;

      const s = {
        radacctid: this.nextId(),
        acctsessionid: '80a0099f',
        acctuniqueid: `u_${this.nextId()}`,
        username: resellerCard.username,
        nasipaddress: '10.10.0.2',
        modem_ip: modem.ip,
        modem_name: modem.name,
        nasportid: modem.name,
        acctstarttime: resellerCard.first_used_at,
        acctstoptime: null,
        acctupdatetime: new Date().toISOString(),
        acctsessiontime: resellerCard.used_uptime_seconds,
        acctinputoctets: resellerCard.used_upload_bytes,
        acctoutputoctets: resellerCard.used_download_bytes,
        calledstationid: modem.name,
        callingstationid: resellerCard.bound_mac,
        framedipaddress: resellerCard.last_ip,
        acctterminatecause: null,
      };
      this.radacct.push(s);
      this.radacct_history.push(s);
    }
  }

  _normalizeProfileDto(dto) {
    const name = String(dto.name || '').trim();
    if (!name) throw new Error('الاسم البرمجي للباقة مطلوب');

    const displayName = String(dto.displayName ?? dto.display_name ?? '').trim() || name;
    const speedLimit = String(dto.speedLimit ?? dto.speed_limit ?? '').trim();

    const rawTimeLimit = dto.timeLimit ?? dto.time_limit;
    const timeLimit = Number(rawTimeLimit) > 0 ? Math.round(Number(rawTimeLimit)) : null;

    const rawDataLimitMb = dto.dataLimitMb ?? dto.data_limit_mb;
    const dataLimitMb = Number(rawDataLimitMb) > 0 ? Math.round(Number(rawDataLimitMb)) : null;

    const rawValidityDays = dto.validityDays ?? dto.validity_days;
    const validityDays = Number(rawValidityDays) > 0 ? Math.round(Number(rawValidityDays)) : null;

    const simultaneousUse = Number(dto.simultaneousUse ?? dto.simultaneous_use ?? 1) || 1;
    const portLimit = Number(dto.portLimit ?? dto.port_limit ?? 1) || 1;

    return {
      name,
      displayName,
      price: Number(dto.price || 0),
      costPrice: Number(dto.costPrice ?? dto.cost_price ?? 0),
      speedLimit,
      timeLimit,
      dataLimitMb,
      validityDays,
      simultaneousUse,
      portLimit,
    };
  }

  createProfile(dto) {
    const id = this.profiles_meta.reduce((m, p) => Math.max(m, p.id), 0) + 1;
    const p = this._normalizeProfileDto(dto);
    if (this.profiles_meta.some((x) => x.name === p.name)) {
      throw new Error('الاسم البرمجي للباقة مستخدم بالفعل');
    }

    const row = {
      id,
      name: p.name,
      display_name: p.displayName,
      price: p.price,
      cost_price: p.costPrice,
      speed_limit: p.speedLimit,
      time_limit: p.timeLimit,
      data_limit_mb: p.dataLimitMb,
      validity_days: p.validityDays,
      simultaneous_use: p.simultaneousUse,
      port_limit: p.portLimit,
      is_active: 1,
    };
    this.profiles_meta.push(row);
    this.syncGroupRadiusTables(p);
    return row;
  }

  updateProfile(id, dto) {
    const profileId = Number(id);
    const existing = this.profiles_meta.find((item) => item.id === profileId);
    if (!existing) throw new Error('الباقة غير موجودة');

    const p = this._normalizeProfileDto(dto);
    const oldName = existing.name;
    if (p.name !== oldName && this.profiles_meta.some((x) => x.name === p.name && x.id !== profileId)) {
      throw new Error('الاسم البرمجي للباقة مستخدم بالفعل لباقة أخرى');
    }

    existing.name = p.name;
    existing.display_name = p.displayName;
    existing.price = p.price;
    existing.cost_price = p.costPrice;
    existing.speed_limit = p.speedLimit;
    existing.time_limit = p.timeLimit;
    existing.data_limit_mb = p.dataLimitMb;
    existing.validity_days = p.validityDays;
    existing.simultaneous_use = p.simultaneousUse;
    existing.port_limit = p.portLimit;

    if (p.name !== oldName) {
      this.radgroupreply = this.radgroupreply.filter((r) => r.groupname !== oldName);
      this.radgroupcheck = this.radgroupcheck.filter((c) => c.groupname !== oldName);
      this.radusergroup.forEach((u) => {
        if (u.groupname === oldName) u.groupname = p.name;
      });
    }

    this.voucher_cards.forEach((c) => {
      if (c.profile_id === profileId) {
        c.profile_name = p.name;
        c.profile_display_name = p.displayName;
        c.price = p.price;
        c.speed_limit = p.speedLimit;
        c.time_limit = p.timeLimit;
        c.data_limit_mb = p.dataLimitMb;
        c.validity_days = p.validityDays;
      }
    });
    this.voucher_batches.forEach((b) => {
      if (b.profile_id === profileId) {
        b.profile_display_name = p.displayName;
        b.speed_limit = p.speedLimit;
        b.price = p.price;
      }
    });

    this.syncGroupRadiusTables(p);
    return existing;
  }

  deleteProfile(id) {
    const profileId = Number(id);
    const idx = this.profiles_meta.findIndex((p) => p.id === profileId);
    if (idx === -1) throw new Error('الباقة غير موجودة');

    const cardsCount = this.voucher_cards.filter((c) => c.profile_id === profileId).length;
    if (cardsCount > 0) {
      throw new Error(`لا يمكن حذف هذه الباقة لوجود ${cardsCount} كرت مرتبط بها. استخدم زر "تعديل" لتحديث الباقة بأمان دون التأثير على الكروت.`);
    }

    const batchesCount = this.voucher_batches.filter((b) => b.profile_id === profileId).length;
    if (batchesCount > 0) {
      throw new Error(`لا يمكن حذف هذه الباقة لوجود ${batchesCount} دفعة مرتبطة بها. يمكنك تعديل الباقة مباشرة بدلاً من حذفها.`);
    }

    const groupname = this.profiles_meta[idx].name;
    this.profiles_meta.splice(idx, 1);
    this.radgroupreply = this.radgroupreply.filter((r) => r.groupname !== groupname);
    this.radgroupcheck = this.radgroupcheck.filter((c) => c.groupname !== groupname);
  }

  syncGroupRadiusTables(dto) {
    this.radgroupreply = this.radgroupreply.filter((r) => r.groupname !== dto.name);
    this.radgroupcheck = this.radgroupcheck.filter((c) => c.groupname !== dto.name);

    const speedLimit = String(dto.speedLimit ?? dto.speed_limit ?? '').trim();
    if (speedLimit) {
      this.radgroupreply.push({
        id: this.nextId(),
        groupname: dto.name,
        attribute: 'Mikrotik-Rate-Limit',
        op: '=',
        value: speedLimit,
      });
    }

    this.radgroupreply.push(
      { id: this.nextId(), groupname: dto.name, attribute: 'Port-Limit', op: '=', value: String(dto.portLimit || 1) },
      { id: this.nextId(), groupname: dto.name, attribute: 'Acct-Interim-Interval', op: ':=', value: '60' },
      { id: this.nextId(), groupname: dto.name, attribute: 'Fall-Through', op: '=', value: 'Yes' }
    );

    if (dto.timeLimit && dto.timeLimit > 0) {
      this.radgroupreply.push({
        id: this.nextId(),
        groupname: dto.name,
        attribute: 'Session-Timeout',
        op: ':=',
        value: String(dto.timeLimit),
      });
    }

    if (dto.dataLimitMb && dto.dataLimitMb > 0) {
      const FOUR_GIB = 4294967296n;
      const totalBytes = BigInt(dto.dataLimitMb) * 1048576n;
      const gigawords = totalBytes / FOUR_GIB;
      const lowBytes = totalBytes % FOUR_GIB;
      this.radgroupreply.push({
        id: this.nextId(),
        groupname: dto.name,
        attribute: 'Mikrotik-Total-Limit',
        op: ':=',
        value: lowBytes.toString(),
      });
      if (gigawords > 0n) {
        this.radgroupreply.push({
          id: this.nextId(),
          groupname: dto.name,
          attribute: 'Mikrotik-Total-Limit-Gigawords',
          op: ':=',
          value: gigawords.toString(),
        });
      }
    }

    this.radgroupcheck.push({
      id: this.nextId(),
      groupname: dto.name,
      attribute: 'Simultaneous-Use',
      op: ':=',
      value: String(dto.simultaneousUse || 1),
    });

    if (dto.timeLimit && dto.timeLimit > 0) {
      this.radgroupcheck.push({
        id: this.nextId(),
        groupname: dto.name,
        attribute: 'Max-All-Session',
        op: ':=',
        value: String(dto.timeLimit),
      });
    }
  }

  _parseSimultaneousUse(rawValue) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
      return null;
    }
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      const err = new Error('عدد المستخدمين يجب أن يكون رقماً صحيحاً بين 1 و 200');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  }

  _applyCardSimultaneousUse(username, customLimit, profileDefaultLimit = 1) {
    const parsed = this._parseSimultaneousUse(customLimit);
    const defaultLimit = Number(profileDefaultLimit || 1) || 1;

    this.radcheck = this.radcheck.filter(
      (r) => !(r.username === username && r.attribute === 'Simultaneous-Use')
    );
    this.radreply = this.radreply.filter(
      (r) => !(r.username === username && r.attribute === 'Port-Limit')
    );
    this.radusergroup = this.radusergroup.filter(
      (u) => !(u.username === username && String(u.groupname || '').startsWith('__sim_use_'))
    );

    if (parsed !== null && parsed !== defaultLimit) {
      const grp = `__sim_use_${parsed}`;
      this.radcheck.push({
        id: this.nextId(),
        username,
        attribute: 'Simultaneous-Use',
        op: ':=',
        value: String(parsed),
      });
      this.radreply.push({
        id: this.nextId(),
        username,
        attribute: 'Port-Limit',
        op: ':=',
        value: String(parsed),
      });
      this.radgroupcheck = this.radgroupcheck.filter(
        (c) => !(c.groupname === grp && c.attribute === 'Simultaneous-Use')
      );
      this.radgroupcheck.push({
        id: this.nextId(),
        groupname: grp,
        attribute: 'Simultaneous-Use',
        op: ':=',
        value: String(parsed),
      });
      this.radgroupreply = this.radgroupreply.filter(
        (r) => !(r.groupname === grp && r.attribute === 'Port-Limit')
      );
      this.radgroupreply.push({
        id: this.nextId(),
        groupname: grp,
        attribute: 'Port-Limit',
        op: ':=',
        value: String(parsed),
      });
      this.radusergroup.push({
        id: this.nextId(),
        username,
        groupname: grp,
        priority: 2,
      });
      return parsed;
    }

    return null;
  }

  generateBatch(dto, actor) {
    const profile = this.profiles_meta.find((p) => p.id === Number(dto.profileId));
    if (!profile) throw new Error('الباقة المختارة غير موجودة');

    const targetResellerId =
      actor.role === 'SUPER_ADMIN' && dto.resellerId ? Number(dto.resellerId) : actor.id;
    const reseller = this.resellers.find((r) => r.id === targetResellerId);
    if (!reseller || !reseller.is_active) {
      throw new Error('حساب الموزع غير موجود أو موقوف');
    }

    const generationMode = String(dto.generationMode || 'RANDOM').toUpperCase() === 'CUSTOM' ? 'CUSTOM' : 'RANDOM';
    let quantity;
    let customUsername = '';
    let customPassword = '';
    let customNotes = '';
    let requestedSimUse = null;

    if (generationMode === 'CUSTOM') {
      quantity = 1;
      customUsername = String(dto.customUsername || '').trim();
      if (!/^[A-Za-z0-9._@-]{2,64}$/.test(customUsername)) {
        const err = new Error(
          'اسم المستخدم للكرت المخصص يجب أن يكون من 2 إلى 64 حرفاً باللغة الإنجليزية أو الأرقام (بدون مسافات، ويسمح بـ . _ - @)'
        );
        err.statusCode = 400;
        throw err;
      }
      if (dto.voucherType === 'USER_PASS') {
        customPassword = String(dto.customPassword || '').trim();
        if (!customPassword || customPassword.length < 2 || customPassword.length > 64 || /\s/.test(customPassword)) {
          const err = new Error('يرجى إدخال كلمة مرور صالحة (من 2 إلى 64 حرفاً بدون مسافات)');
          err.statusCode = 400;
          throw err;
        }
      } else {
        customPassword = customUsername;
      }
      requestedSimUse = this._parseSimultaneousUse(dto.simultaneousUse);
      customNotes = String(dto.notes || '').trim().slice(0, 255);
    } else {
      quantity = Math.max(1, Math.min(2000, Number(dto.quantity || 40)));
    }

    const unitCost = Number(profile.cost_price);
    const totalCost = Number((unitCost * quantity).toFixed(2));
    const unitPrice = Number(profile.price || 0);
    const totalPrice = Number((unitPrice * quantity).toFixed(2));
    const balanceBefore = reseller.balance;

    if (reseller.role !== 'SUPER_ADMIN') {
      if (totalCost > reseller.balance + reseller.credit_limit) {
        throw new Error(
          `رصيد الموزع غير كافٍ. التكلفة المطلوبة: ${totalCost} ر.ي، المتاح (شامل الائتمان): ${(
            reseller.balance + reseller.credit_limit
          ).toFixed(2)} ر.ي`
        );
      }
    }

    const existingUsers = new Set([
      ...this.radcheck.map((r) => r.username),
      ...this.voucher_cards.map((c) => c.username),
    ]);
    const batchCode = `B-${Date.now().toString(36).toUpperCase().slice(-5)}-${randomCode(
      3,
      CHARSETS.ALPHANUMERIC_UPPER
    )}`;
    const batchId = this.voucher_batches.length + 1;

    let prefix = String(dto.prefix || '').trim();
    let codeLength = Number(dto.codeLength || 8);
    let charsetType = CHARSETS[dto.charsetType] ? dto.charsetType : 'NUMERIC';
    const cards = [];

    if (generationMode === 'CUSTOM') {
      if (existingUsers.has(customUsername)) {
        const err = new Error(`اسم المستخدم (${customUsername}) مستخدم بالفعل في النظام، يرجى اختيار اسم أو رقم آخر`);
        err.statusCode = 400;
        throw err;
      }
      prefix = '';
      codeLength = customUsername.length;
      charsetType = 'ALPHANUMERIC_MIXED';
      cards.push({
        username: customUsername,
        cleartextPassword: customPassword,
        serialNumber: `${batchCode}-0001`,
      });
    } else {
      const randLen = Math.max(4, codeLength - prefix.length);
      const alphabet = CHARSETS[charsetType];
      while (cards.length < quantity) {
        const candidate = `${prefix}${randomCode(randLen, alphabet)}`;
        if (!existingUsers.has(candidate)) {
          existingUsers.add(candidate);
          const seq = String(cards.length + 1).padStart(4, '0');
          const cleartextPassword =
            dto.voucherType === 'PIN_ONLY' ? candidate : randomCode(4, CHARSETS.ALPHANUMERIC_MIXED);
          cards.push({
            username: candidate,
            cleartextPassword,
            serialNumber: `${batchCode}-${seq}`,
          });
        }
      }
    }

    const effectiveNotes = generationMode === 'CUSTOM' ? (customNotes || null) : (dto.notes || null);
    const savedSimUse =
      generationMode === 'CUSTOM' && requestedSimUse !== null && requestedSimUse !== Number(profile.simultaneous_use || 1)
        ? requestedSimUse
        : null;

    const batchRecord = {
      id: batchId,
      batch_code: batchCode,
      profile_id: profile.id,
      profile_display_name: profile.display_name,
      speed_limit: profile.speed_limit,
      data_limit_mb: profile.data_limit_mb,
      time_limit: profile.time_limit,
      validity_days: profile.validity_days,
      price: profile.price,
      quantity,
      reseller_id: targetResellerId,
      reseller_name: reseller.name,
      voucher_type: dto.voucherType === 'USER_PASS' ? 'USER_PASS' : 'PIN_ONLY',
      prefix,
      code_length: codeLength,
      charset_type: charsetType,
      unit_cost: unitCost,
      total_cost: totalCost,
      unit_price: unitPrice,
      total_price: totalPrice,
      notes: effectiveNotes,
      template_id: dto.templateId && Number(dto.templateId) > 0 ? Number(dto.templateId) : null,
      created_at: new Date().toISOString(),
    };
    this.voucher_batches.unshift(batchRecord);

    for (const card of cards) {
      this.radcheck.push({
        id: this.nextId(),
        username: card.username,
        attribute: 'Cleartext-Password',
        op: ':=',
        value: card.cleartextPassword,
      });
      this.radusergroup.push({
        id: this.nextId(),
        username: card.username,
        groupname: profile.name,
        priority: 1,
      });
      this.voucher_cards.push({
        id: this.nextId(),
        batch_id: batchId,
        batch_code: batchCode,
        reseller_id: targetResellerId,
        reseller_username: reseller.username,
        reseller_name: reseller.name,
        profile_id: profile.id,
        profile_name: profile.name,
        profile_display_name: profile.display_name,
        price: profile.price,
        speed_limit: profile.speed_limit,
        data_limit_mb: profile.data_limit_mb,
        time_limit: profile.time_limit,
        validity_days: profile.validity_days,
        simultaneous_use: savedSimUse,
        username: card.username,
        cleartext_password: card.cleartextPassword,
        serial_number: card.serialNumber,
        status: 'UNUSED',
        is_disabled: false,
        bound_mac: null,
        last_ip: null,
        last_mac: null,
        modem_ip: null,
        modem_name: null,
        used_upload_bytes: 0,
        used_download_bytes: 0,
        used_uptime_seconds: 0,
        first_used_at: null,
        expires_at: null,
        notes: effectiveNotes || '',
        created_at: new Date().toISOString(),
      });
    }

    if (generationMode === 'CUSTOM' && requestedSimUse !== null) {
      this._applyCardSimultaneousUse(customUsername, requestedSimUse, profile.simultaneous_use);
    }

    reseller.balance = Number((balanceBefore - totalCost).toFixed(2));
    const txDesc = generationMode === 'CUSTOM'
      ? `إنشاء كرت مخصص (${customUsername}) - ${profile.display_name} - دفعة ${batchCode}`
      : `توليد ${quantity} كرت (${profile.display_name}) - دفعة ${batchCode}`;
    this.reseller_transactions.unshift({
      id: this.nextId(),
      reseller_id: targetResellerId,
      reseller_name: reseller.name,
      batch_id: batchId,
      type: 'BATCH_DEDUCTION',
      amount: totalCost,
      balance_before: balanceBefore,
      balance_after: reseller.balance,
      description: txDesc,
      created_at: new Date().toISOString(),
    });

    return {
      batchId,
      batchCode,
      quantity,
      profileName: profile.name,
      profileDisplayName: profile.display_name,
      price: profile.price,
      totalCost,
      balanceAfter: reseller.balance,
      cards,
    };
  }

  _computeLiveCardState(card) {
    const profile = this.profiles_meta.find((p) => p.id === card.profile_id) || null;
    const isOnline = this.radacct.some((s) => s.username === card.username);
    const hasReject = this.radcheck.some(
      (r) => r.username === card.username && r.attribute === 'Auth-Type' && r.value === 'Reject'
    );
    const sessions = this.radacct_history.filter((s) => s.username === card.username);

    let firstSessionStart = null;
    let lastSessionStop = null;
    let totalTime = 0;
    let totalUp = 0;
    let totalDown = 0;
    if (sessions.length > 0) {
      for (const s of sessions) {
        totalTime += Number(s.acctsessiontime || 0);
        totalUp += Number(s.acctinputoctets || 0);
        totalDown += Number(s.acctoutputoctets || 0);
        if (s.acctstarttime && (!firstSessionStart || new Date(s.acctstarttime) < new Date(firstSessionStart))) {
          firstSessionStart = s.acctstarttime;
        }
        const stopRef = s.acctstoptime || s.acctupdatetime || s.acctstarttime;
        if (stopRef && (!lastSessionStop || new Date(stopRef) > new Date(lastSessionStop))) {
          lastSessionStop = stopRef;
        }
      }
    } else {
      totalTime = Number(card.used_uptime_seconds || 0);
      totalUp = Number(card.used_upload_bytes || 0);
      totalDown = Number(card.used_download_bytes || 0);
    }

    const totalBytes = totalUp + totalDown;
    const effectiveFirstUsedAt = card.first_used_at || firstSessionStart || null;
    const validityDays = profile?.validity_days ?? card.validity_days ?? null;
    let effectiveExpiresAt = card.expires_at || null;
    if (!effectiveExpiresAt && effectiveFirstUsedAt && Number(validityDays) > 0) {
      const d = new Date(effectiveFirstUsedAt);
      if (!Number.isNaN(d.getTime())) {
        effectiveExpiresAt = new Date(d.getTime() + Number(validityDays) * 86400000).toISOString();
      }
    }

    const timeLimit = profile?.time_limit ?? card.time_limit ?? null;
    const dataLimitMb = profile?.data_limit_mb ?? card.data_limit_mb ?? null;
    const totalQuotaBytes = dataLimitMb && Number(dataLimitMb) > 0 ? Number(dataLimitMb) * 1048576 : null;

    const isDisabled = card.status === 'DISABLED' || Boolean(card.is_disabled) || hasReject;
    const expiredByTime = Boolean(timeLimit && Number(timeLimit) > 0 && totalTime >= Number(timeLimit));
    const expiredByValidity = Boolean(effectiveExpiresAt && new Date(effectiveExpiresAt).getTime() <= Date.now());
    const expiredByData = Boolean(totalQuotaBytes !== null && totalQuotaBytes > 0 && totalBytes >= totalQuotaBytes);
    const isExpired = expiredByTime || expiredByValidity || expiredByData || card.status === 'EXPIRED';
    const isActive = isOnline || sessions.length > 0 || Boolean(effectiveFirstUsedAt) || card.status === 'ACTIVE';
    const effectiveStatus = isDisabled ? 'DISABLED' : (isExpired ? 'EXPIRED' : (isActive ? 'ACTIVE' : 'UNUSED'));

    let primaryExpiredReason = null;
    if (effectiveStatus === 'EXPIRED') {
      const expTs = effectiveExpiresAt ? new Date(effectiveExpiresAt).getTime() : NaN;
      const lastStopTs = lastSessionStop ? new Date(lastSessionStop).getTime() : NaN;
      const stoppedBeforeValidity =
        !expiredByValidity || Number.isNaN(expTs) || Number.isNaN(lastStopTs) || lastStopTs <= expTs;

      if (expiredByData && stoppedBeforeValidity) {
        primaryExpiredReason = 'DATA';
      } else if (expiredByTime && stoppedBeforeValidity) {
        primaryExpiredReason = 'TIME';
      } else if (expiredByValidity) {
        primaryExpiredReason = 'VALIDITY';
      } else if (expiredByData) {
        primaryExpiredReason = 'DATA';
      } else if (expiredByTime) {
        primaryExpiredReason = 'TIME';
      } else {
        primaryExpiredReason = 'OTHER';
      }
    }

    const simCheckRow = this.radcheck.find(
      (r) => r.username === card.username && r.attribute === 'Simultaneous-Use'
    );
    const profileSim = Number(profile?.simultaneous_use || 1) || 1;
    const rawCustomSim = simCheckRow ? Number(simCheckRow.value) : (card.simultaneous_use ? Number(card.simultaneous_use) : null);
    const customSim = rawCustomSim && rawCustomSim > 0 ? rawCustomSim : null;

    return {
      status: effectiveStatus,
      is_online: isOnline,
      first_used_at: effectiveFirstUsedAt,
      expires_at: effectiveExpiresAt,
      used_uptime_seconds: totalTime,
      used_upload_bytes: totalUp,
      used_download_bytes: totalDown,
      used_total_bytes: totalBytes,
      expired_by_time: expiredByTime,
      expired_by_validity: expiredByValidity,
      expired_by_data: expiredByData,
      primary_expired_reason: primaryExpiredReason,
      effective_simultaneous_use: customSim || profileSim,
    };
  }

  /**
   * Retrieves full User/Card Details matching MikroTik User Manager + Sessions History
   */
  getCardDetails(username) {
    const card = this.voucher_cards.find((c) => c.username === username);
    if (!card) throw new Error('الكرت غير موجود في قاعدة البيانات');

    const profile =
      this.profiles_meta.find((p) => p.id === card.profile_id) || this.profiles_meta[0];
    const activeSession = this.radacct.find((s) => s.username === username) || null;
    const sessions = this.radacct_history
      .filter((s) => s.username === username)
      .slice()
      .reverse();

    const live = this._computeLiveCardState(card);
    const totalLimitSeconds = profile?.time_limit || null;
    const remainingSeconds = totalLimitSeconds
      ? Math.max(0, totalLimitSeconds - live.used_uptime_seconds)
      : null;
    const dataLimitMb = profile?.data_limit_mb ?? null;
    const totalQuotaBytes = dataLimitMb ? Number(dataLimitMb) * 1048576 : null;
    const remainingBytes = totalQuotaBytes !== null ? Math.max(0, totalQuotaBytes - live.used_total_bytes) : null;
    const simCheckRow = this.radcheck.find(
      (r) => r.username === username && r.attribute === 'Simultaneous-Use'
    );
    const profileSim = Number(profile?.simultaneous_use || 1) || 1;
    const rawCustomSim = simCheckRow ? Number(simCheckRow.value) : (card.simultaneous_use ? Number(card.simultaneous_use) : null);
    const customSim = rawCustomSim && rawCustomSim > 0 ? rawCustomSim : null;
    const effectiveSim = customSim || profileSim;
    const activeSessionsCount = this.radacct.filter((s) => s.username === username).length;

    return {
      card: {
        ...card,
        ...live,
        profile_name: profile?.name || card.profile_name,
        profile_display_name: profile?.display_name || card.profile_display_name,
        speed_limit: card.custom_rate_limit || profile?.speed_limit || '',
        data_limit_mb: dataLimitMb,
        time_limit: totalLimitSeconds,
        validity_days: profile?.validity_days ?? null,
        profile_simultaneous_use: profileSim,
        custom_simultaneous_use: customSim,
        effective_simultaneous_use: effectiveSim,
        active_sessions_count: activeSessionsCount,
        price: profile?.price ?? card.price ?? 0,
        remaining_bytes: remainingBytes,
        remaining_seconds: remainingSeconds,
        last_ip: activeSession?.framedipaddress || card.last_ip || 'غير معروف',
        last_mac: activeSession?.callingstationid || card.last_mac || 'غير معروف',
        modem_ip: activeSession?.modem_ip || card.modem_ip || 'غير متصل',
        modem_name: activeSession?.modem_name || card.modem_name || '-',
        last_seen: activeSession ? 'متصل الآن (Active)' : (live.expires_at || 'غير معروف'),
      },
      sessions,
      availableProfiles: this.profiles_meta,
    };
  }

  /**
   * Saves edits made inside the User Details Modal (`username`, `password`, `disabled`, `bound_mac`, `profile_id`, `custom_rate_limit`, `notes`)
   */
  updateCardDetails(oldUsername, body) {
    const card = this.voucher_cards.find((c) => c.username === oldUsername);
    if (!card) throw new Error('الكرت غير موجود');

    const newUsername = String(body.username || oldUsername).trim();
    if (!newUsername) throw new Error('اسم المستخدم لا يمكن أن يكون فارغاً');

    if (newUsername !== oldUsername) {
      const collision = this.voucher_cards.find((c) => c.username === newUsername);
      const rcCollision = this.radcheck.find((r) => r.username === newUsername);
      if (collision || rcCollision) throw new Error('اسم المستخدم الجديد مستخدم بالفعل لكرت آخر');

      // Update username in radcheck, radreply, radusergroup, radacct, radacct_history, radacct_archive
      this.radcheck.forEach((r) => {
        if (r.username === oldUsername) r.username = newUsername;
      });
      this.radreply.forEach((r) => {
        if (r.username === oldUsername) r.username = newUsername;
      });
      this.radusergroup.forEach((u) => {
        if (u.username === oldUsername) u.username = newUsername;
      });
      this.radacct.forEach((s) => {
        if (s.username === oldUsername) s.username = newUsername;
      });
      this.radacct_history.forEach((s) => {
        if (s.username === oldUsername) s.username = newUsername;
      });
      this.radacct_archive.forEach((s) => {
        if (s.username === oldUsername) s.username = newUsername;
      });
      card.username = newUsername;
    }

    if (body.cleartext_password !== undefined) {
      card.cleartext_password = String(body.cleartext_password);
      const passRow = this.radcheck.find(
        (r) => r.username === card.username && r.attribute === 'Cleartext-Password'
      );
      if (passRow) passRow.value = card.cleartext_password;
    }

    if (body.profile_id !== undefined && Number(body.profile_id) !== card.profile_id) {
      const newProf = this.profiles_meta.find((p) => p.id === Number(body.profile_id));
      if (newProf) {
        card.profile_id = newProf.id;
        card.profile_name = newProf.name;
        card.profile_display_name = newProf.display_name;
        card.price = newProf.price;
        card.speed_limit = newProf.speed_limit;
        card.data_limit_mb = newProf.data_limit_mb;
        card.time_limit = newProf.time_limit;
        card.validity_days = newProf.validity_days;

        const ug = this.radusergroup.find(
          (u) => u.username === card.username && !String(u.groupname || '').startsWith('__sim_use_')
        );
        if (ug) ug.groupname = newProf.name;
      }
    }

    if (body.simultaneous_use !== undefined) {
      const curProf = this.profiles_meta.find((p) => p.id === Number(card.profile_id));
      card.simultaneous_use = this._applyCardSimultaneousUse(
        card.username,
        body.simultaneous_use,
        curProf?.simultaneous_use || 1
      );
    }

    if (body.custom_rate_limit !== undefined) {
      card.custom_rate_limit = body.custom_rate_limit.trim() || null;
    }

    if (body.bound_mac !== undefined) {
      card.bound_mac = body.bound_mac.trim() || null;
      this.radcheck = this.radcheck.filter(
        (r) => !(r.username === card.username && r.attribute === 'Calling-Station-Id')
      );
      if (card.bound_mac) {
        this.radcheck.push({
          id: this.nextId(),
          username: card.username,
          attribute: 'Calling-Station-Id',
          op: ':=',
          value: card.bound_mac,
        });
      }
    }

    if (body.notes !== undefined) {
      card.notes = body.notes;
    }

    if (body.is_disabled !== undefined) {
      const disableFlag = Boolean(body.is_disabled);
      if (disableFlag) {
        this.executeCardAction(card.username, 'disable');
      } else if (card.status === 'DISABLED') {
        this.executeCardAction(card.username, 'enable');
      }
    }

    return this.getCardDetails(card.username);
  }

  /**
   * Executes the 5 operational actions on a Card/User:
   * - disconnect: Kick active session via CoA/PoD
   * - disable: Set Auth-Type := Reject in radcheck + Kick active session
   * - enable: Remove Auth-Type := Reject from radcheck + Restore status
   * - reset: Smart Reset (`DATA_TIME` | `MAC_ONLY` | `FULL_RESET`)
   * - delete: Kick active session + delete from radcheck, radusergroup, voucher_cards
   */
  executeCardAction(username, action, resetMode = 'FULL_RESET') {
    const cardIdx = this.voucher_cards.findIndex((c) => c.username === username);
    const card = cardIdx !== -1 ? this.voucher_cards[cardIdx] : null;

    if (action === 'disconnect') {
      const sessIdx = this.radacct.findIndex((s) => s.username === username);
      if (sessIdx === -1) {
        throw new Error(`المشترك (${username}) غير متصل حالياً`);
      }
      const sess = this.radacct[sessIdx];
      sess.acctstoptime = new Date().toISOString();
      sess.acctterminatecause = 'Admin-Reset (CoA)';
      this.radacct.splice(sessIdx, 1);
      return {
        message: `تم فصل جلسة المشترك (${username}) فوراً عبر CoA/PoD من المودم ${sess.modem_ip}`,
      };
    }

    if (!card) throw new Error('الكرت غير موجود');

    if (action === 'disable') {
      card.status = 'DISABLED';
      card.is_disabled = true;
      // Add Auth-Type := Reject in radcheck
      const hasReject = this.radcheck.some(
        (r) => r.username === username && r.attribute === 'Auth-Type'
      );
      if (!hasReject) {
        this.radcheck.push({
          id: this.nextId(),
          username,
          attribute: 'Auth-Type',
          op: ':=',
          value: 'Reject',
        });
      }
      // Also kick if currently connected
      const sessIdx = this.radacct.findIndex((s) => s.username === username);
      if (sessIdx !== -1) {
        this.radacct[sessIdx].acctstoptime = new Date().toISOString();
        this.radacct[sessIdx].acctterminatecause = 'Admin-Disable';
        this.radacct.splice(sessIdx, 1);
      }
      return { message: `تم تعطيل الكرت (${username}) ومنعه من الدخول في radcheck` };
    }

    if (action === 'enable') {
      card.is_disabled = false;
      card.status = card.first_used_at ? 'ACTIVE' : 'UNUSED';
      this.radcheck = this.radcheck.filter(
        (r) => !(r.username === username && r.attribute === 'Auth-Type')
      );
      return { message: `تم تمكين الكرت (${username}) وإعادة تفعيله في الشبكة` };
    }

    if (action === 'reset') {
      if (resetMode === 'MAC_ONLY') {
        card.bound_mac = null;
        this.radcheck = this.radcheck.filter(
          (r) => !(r.username === username && r.attribute === 'Calling-Station-Id')
        );
        return { message: `تم فك قفل الماك أدريس للكرت (${username}) بنجاح` };
      }

      if (resetMode === 'DATA_TIME') {
        card.used_upload_bytes = 0;
        card.used_download_bytes = 0;
        card.used_uptime_seconds = 0;
        const closedToArchive = this.radacct_history.filter(
          (s) => s.username === username && s.acctstoptime !== null
        );
        if (closedToArchive.length > 0) this.radacct_archive.push(...closedToArchive);
        this.radacct_history = this.radacct_history.filter(
          (s) => !(s.username === username && s.acctstoptime !== null)
        );
        const active = this.radacct.find((s) => s.username === username);
        if (active) {
          active.acctinputoctets = 0;
          active.acctoutputoctets = 0;
          active.acctsessiontime = 0;
        }
        if (card.status === 'EXPIRED') card.status = 'ACTIVE';
        return { message: `تم تصفير عدادات التحميل والرفع والوقت للكرت (${username})` };
      }

      // FULL_RESET
      const allToArchive = this.radacct_history.filter((s) => s.username === username);
      if (allToArchive.length > 0) this.radacct_archive.push(...allToArchive);
      card.used_upload_bytes = 0;
      card.used_download_bytes = 0;
      card.used_uptime_seconds = 0;
      card.bound_mac = null;
      card.first_used_at = null;
      card.expires_at = null;
      card.is_disabled = false;
      card.status = 'UNUSED';
      this.radacct_history = this.radacct_history.filter((s) => s.username !== username);
      this.radcheck = this.radcheck.filter(
        (r) =>
          !(
            r.username === username &&
            (r.attribute === 'Calling-Station-Id' || r.attribute === 'Auth-Type')
          )
      );
      const sessIdx = this.radacct.findIndex((s) => s.username === username);
      if (sessIdx !== -1) this.radacct.splice(sessIdx, 1);
      return {
        message: `تم التصفير الشامل للكرت (${username}) وإعادته ككرت جديد غير مستخدم`,
      };
    }

    if (action === 'delete') {
      const live = this._computeLiveCardState(card);
      const resellerObj = this.resellers.find((r) => r.id === card.reseller_id);
      const batchObj = this.voucher_batches.find((b) => b.id === card.batch_id);
      const profileObj = this.profiles_meta.find((p) => p.id === card.profile_id);
      this.voucher_cards_archive.push({
        id: this.nextId(),
        original_card_id: card.id,
        batch_id: card.batch_id,
        batch_code: card.batch_code || batchObj?.batch_code || null,
        reseller_id: card.reseller_id,
        reseller_role: resellerObj?.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
        profile_id: card.profile_id,
        profile_name: card.profile_name || profileObj?.name || null,
        profile_display_name: card.profile_display_name || profileObj?.display_name || null,
        username: card.username,
        serial_number: card.serial_number || null,
        unit_price: Number(batchObj?.unit_price ?? card.price ?? profileObj?.price ?? 0),
        unit_cost: Number(batchObj?.unit_cost ?? profileObj?.cost_price ?? 0),
        final_status: live.status,
        primary_expired_reason: live.primary_expired_reason || null,
        first_used_at: live.first_used_at || null,
        expires_at: live.expires_at || null,
        used_uptime_seconds: Number(live.used_uptime_seconds || 0),
        used_upload_bytes: Number(live.used_upload_bytes || 0),
        used_download_bytes: Number(live.used_download_bytes || 0),
        card_created_at: card.created_at || null,
        archived_at: new Date().toISOString(),
      });
      const sessIdx = this.radacct.findIndex((s) => s.username === username);
      if (sessIdx !== -1) this.radacct.splice(sessIdx, 1);
      this.radcheck = this.radcheck.filter((r) => r.username !== username);
      this.radreply = this.radreply.filter((r) => r.username !== username);
      this.radusergroup = this.radusergroup.filter((u) => u.username !== username);
      this.voucher_cards.splice(cardIdx, 1);
      return { message: `تم حذف الكرت (${username}) نهائياً من النظام وجداول FreeRADIUS` };
    }

    throw new Error('إجراء غير معروف');
  }

  _filterCardsList(actor, filters = {}, { includeStatus = true } = {}) {
    let list = (
      actor.role === 'SUPER_ADMIN'
        ? this.voucher_cards
        : this.voucher_cards.filter((c) => c.reseller_id === actor.id)
    ).map((c) => ({ ...c, ...this._computeLiveCardState(c) }));

    if (actor.role === 'SUPER_ADMIN' && filters.resellerId && filters.resellerId !== 'ALL') {
      list = list.filter((c) => String(c.reseller_id) === String(filters.resellerId));
    }

    if (filters.profileId && filters.profileId !== 'ALL') {
      list = list.filter((c) => String(c.profile_id) === String(filters.profileId));
    }

    if (filters.batchId && filters.batchId !== 'ALL') {
      list = list.filter((c) => String(c.batch_id) === String(filters.batchId));
    }

    if (includeStatus && filters.status && filters.status !== 'ALL') {
      list = list.filter((c) => c.status === filters.status);
    }

    const expReason = String(filters.expiredReason || 'ALL').toUpperCase();
    if (includeStatus && (filters.status === 'EXPIRED' || expReason !== 'ALL')) {
      if (['TIME', 'VALIDITY', 'DATA', 'OTHER'].includes(expReason)) {
        list = list.filter((c) => c.status === 'EXPIRED' && c.primary_expired_reason === expReason);
      }
    }

    const olderDays = Number(filters.expiredOlderThanDays);
    if (includeStatus && Number.isFinite(olderDays) && olderDays > 0) {
      const cutoffMs = Date.now() - Math.floor(olderDays) * 86400000;
      list = list.filter((c) => {
        if (c.status !== 'EXPIRED') return false;
        const ref = c.expires_at || c.first_used_at || c.created_at;
        const ts = ref ? new Date(ref).getTime() : 0;
        return ts > 0 && ts <= cutoffMs;
      });
    }

    const search = String(filters.search || '').trim().toLowerCase();
    if (search) {
      list = list.filter(
        (c) =>
          c.username.toLowerCase().includes(search) ||
          (c.serial_number && c.serial_number.toLowerCase().includes(search)) ||
          (c.last_ip && c.last_ip.toLowerCase().includes(search)) ||
          (c.last_mac && c.last_mac.toLowerCase().includes(search)) ||
          (c.modem_ip && c.modem_ip.toLowerCase().includes(search))
      );
    }

    return list;
  }

  getCardsDirectory(actor, filters = {}) {
    const allowedLimits = [20, 50, 100, 250, 500, 1000];
    const limit = allowedLimits.includes(Number(filters.limit)) ? Number(filters.limit) : 50;
    const requestedPage = Math.max(1, parseInt(filters.page, 10) || 1);

    const baseList = this._filterCardsList(actor, filters, { includeStatus: false });
    const statusCounts = { ALL: baseList.length, UNUSED: 0, ACTIVE: 0, EXPIRED: 0, DISABLED: 0 };
    const expiredReasonCounts = { ALL: 0, TIME: 0, VALIDITY: 0, DATA: 0, OTHER: 0 };
    for (const c of baseList) {
      if (Object.prototype.hasOwnProperty.call(statusCounts, c.status)) {
        statusCounts[c.status] += 1;
      }
      if (c.status === 'EXPIRED') {
        expiredReasonCounts.ALL += 1;
        const reasonKey = c.primary_expired_reason && Object.prototype.hasOwnProperty.call(expiredReasonCounts, c.primary_expired_reason)
          ? c.primary_expired_reason
          : 'OTHER';
        expiredReasonCounts[reasonKey] += 1;
      }
    }

    let list = this._filterCardsList(actor, filters, { includeStatus: true }).slice();

    const sort = filters.sort || 'newest';
    if (sort === 'oldest') {
      list.sort((a, b) => Number(a.id) - Number(b.id));
    } else if (sort === 'username_asc') {
      list.sort((a, b) => String(a.username).localeCompare(String(b.username)));
    } else if (sort === 'expires_asc') {
      list.sort((a, b) => {
        const ea = a.expires_at ? new Date(a.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
        const eb = b.expires_at ? new Date(b.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
        return ea !== eb ? ea - eb : Number(b.id) - Number(a.id);
      });
    } else {
      list.sort((a, b) => Number(b.id) - Number(a.id));
    }

    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(requestedPage, totalPages);
    const offset = (safePage - 1) * limit;
    const enriched = list.slice(offset, offset + limit);

    return {
      count: enriched.length,
      cards: enriched,
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
      },
      statusCounts,
      expiredReasonCounts,
    };
  }

  _resolveBulkTargets(actor, payload = {}) {
    const isSuper = actor.role === 'SUPER_ADMIN';
    let rows = [];

    if (payload.selectAllFiltered) {
      rows = this._filterCardsList(actor, payload.filters || {}, { includeStatus: true });
    } else {
      const wanted = new Set(
        (Array.isArray(payload.usernames) ? payload.usernames : [])
          .map((u) => String(u || '').trim())
          .filter(Boolean)
      );
      rows = this.voucher_cards
        .filter((c) => wanted.has(c.username) && (isSuper || c.reseller_id === actor.id))
        .map((c) => ({ ...c, ...this._computeLiveCardState(c) }));
    }

    const onlineSet = new Set(this.radacct.map((s) => s.username));
    return { rows, onlineSet };
  }

  previewBulkCardAction(actor, payload = {}) {
    const { rows, onlineSet } = this._resolveBulkTargets(actor, payload);
    const breakdown = { UNUSED: 0, ACTIVE: 0, EXPIRED: 0, DISABLED: 0 };
    let onlineCount = 0;
    let nonActiveCount = 0;

    for (const c of rows) {
      if (Object.prototype.hasOwnProperty.call(breakdown, c.status)) {
        breakdown[c.status] += 1;
      }
      const isOnline = onlineSet.has(c.username);
      if (isOnline) onlineCount += 1;
      if (c.status !== 'ACTIVE' && !isOnline) nonActiveCount += 1;
    }

    return {
      total: rows.length,
      onlineCount,
      nonActiveCount,
      breakdown,
    };
  }

  executeBulkCardAction(actor, payload = {}) {
    const action = String(payload.action || '').trim();
    const resetMode = String(payload.resetMode || 'FULL_RESET').trim();
    if (!['delete', 'disable', 'enable', 'reset', 'disconnect'].includes(action)) {
      throw new Error('الإجراء الجماعي المطلوب غير مدعوم');
    }

    const { rows, onlineSet } = this._resolveBulkTargets(actor, payload);
    const excludeActive = Boolean(payload.excludeActive);
    const targetRows = excludeActive
      ? rows.filter((c) => c.status !== 'ACTIVE' && !onlineSet.has(c.username))
      : rows;

    const skipped = rows.length - targetRows.length;
    if (targetRows.length === 0) {
      return {
        totalTargeted: 0,
        succeeded: 0,
        skipped,
        disconnectedOnline: 0,
        action,
        message:
          skipped > 0
            ? `لم يتم تنفيذ الإجراء: تم استثناء جميع الكروت المحددة (${skipped}) لأنها نشطة أو متصلة حالياً`
            : 'لا توجد كروت مطابقة لتنفيذ الإجراء عليها',
      };
    }

    let succeeded = 0;
    let disconnectedOnline = 0;

    for (const card of targetRows) {
      const wasOnline = onlineSet.has(card.username);
      if (action === 'disconnect') {
        if (!wasOnline) continue;
        this.executeCardAction(card.username, 'disconnect', resetMode);
        disconnectedOnline += 1;
        succeeded += 1;
      } else {
        if (wasOnline && (action === 'delete' || action === 'disable' || (action === 'reset' && resetMode === 'FULL_RESET'))) {
          disconnectedOnline += 1;
        }
        this.executeCardAction(card.username, action, resetMode);
        succeeded += 1;
      }
    }

    const msgByAction = {
      disconnect:
        disconnectedOnline > 0
          ? `تم فصل ${disconnectedOnline} جلسة نشطة من أصل ${targetRows.length} كرت محدد`
          : 'لا توجد جلسات متصلة حالياً ضمن الكروت المحددة',
      disable: `تم تعطيل ${succeeded} كرت بنجاح` + (disconnectedOnline ? ` (وفصل ${disconnectedOnline} جلسة نشطة)` : ''),
      enable: `تم تمكين ${succeeded} كرت وإعادتها للعمل بنجاح`,
      reset:
        resetMode === 'MAC_ONLY'
          ? `تم فك قفل الماك أدريس لـ ${succeeded} كرت بنجاح`
          : resetMode === 'DATA_TIME'
            ? `تم تصفير استهلاك البيانات والوقت لـ ${succeeded} كرت بنجاح`
            : `تم التصفير الشامل لـ ${succeeded} كرت وإعادتها ككروت جديدة`,
      delete:
        `تم حذف ${succeeded} كرت نهائياً من النظام وجداول FreeRADIUS` +
        (disconnectedOnline ? ` (تم فصل ${disconnectedOnline} جلسة نشطة قبل الحذف)` : '') +
        (skipped ? ` — تم استثناء ${skipped} كرت نشط` : ''),
    };

    return {
      totalTargeted: targetRows.length,
      succeeded,
      skipped,
      disconnectedOnline,
      action,
      message: msgByAction[action],
    };
  }

  exportCards(actor, payload = {}) {
    const { rows } = this._resolveBulkTargets(actor, payload);
    const cards = rows.slice(0, 5000).map((c) => ({
      username: c.username,
      cleartext_password: c.cleartext_password,
      serial_number: c.serial_number,
      status: c.status,
      profile_name: c.profile_name,
      profile_display_name: c.profile_display_name,
      batch_code: c.batch_code,
      reseller_username: c.reseller_username,
      first_used_at: c.first_used_at,
      expires_at: c.expires_at,
      created_at: c.created_at,
    }));
    return { cards };
  }

  getReportsSummary(actor, filters = {}) {
    const isSuper = actor.role === 'SUPER_ADMIN';
    const range = resolveReportDateRange(filters);
    const mode = String(filters.mode || 'activated').toLowerCase() === 'batches' ? 'batches' : 'activated';
    const profileId = filters.profileId && filters.profileId !== 'ALL' ? Number(filters.profileId) : null;
    const resellerId = !isSuper
      ? Number(actor.id)
      : (filters.resellerId && filters.resellerId !== 'ALL' ? Number(filters.resellerId) : null);
    const nasIp = filters.nasIp && filters.nasIp !== 'ALL' ? String(filters.nasIp).trim() : null;

    const pad2 = (n) => String(n).padStart(2, '0');
    const toLocalDayKey = (val) => {
      if (!val) return '';
      const d = new Date(val);
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    };

    const inCurrentRange = (val) => {
      const dk = toLocalDayKey(val);
      return dk >= range.dateFrom && dk <= range.dateTo;
    };
    const inPrevRange = (val) => {
      const dk = toLocalDayKey(val);
      return dk >= range.prevDateFrom && dk <= range.prevDateTo;
    };

    const nasNameMap = new Map(this.nas.map((n) => [String(n.nasname), n.shortname || n.nasname]));
    const batchById = new Map(this.voucher_batches.map((b) => [Number(b.id), b]));
    const profileById = new Map(this.profiles_meta.map((p) => [Number(p.id), p]));
    const resellerById = new Map(this.resellers.map((r) => [Number(r.id), r]));

    // Build combined live + archived cards lookup
    const liveCards = this.voucher_cards.map((c) => {
      const live = this._computeLiveCardState(c);
      const b = batchById.get(Number(c.batch_id));
      const p = profileById.get(Number(c.profile_id));
      const r = resellerById.get(Number(c.reseller_id));
      return {
        username: c.username,
        reseller_id: Number(c.reseller_id),
        reseller_role: r?.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
        reseller_name: r?.name || c.reseller_name || '-',
        profile_id: Number(c.profile_id),
        profile_name: c.profile_name || p?.name || '-',
        profile_display_name: c.profile_display_name || p?.display_name || '-',
        batch_code: c.batch_code || b?.batch_code || '-',
        unit_price: Number(b?.unit_price ?? c.price ?? p?.price ?? 0),
        unit_cost: Number(b?.unit_cost ?? p?.cost_price ?? 0),
        status: live.status,
        primary_expired_reason: live.primary_expired_reason,
        first_used_at: live.first_used_at,
        used_total_bytes: live.used_total_bytes,
        used_uptime_seconds: live.used_uptime_seconds,
      };
    });
    const liveNames = new Set(liveCards.map((c) => c.username));
    const archCards = this.voucher_cards_archive
      .filter((a) => !liveNames.has(a.username))
      .map((a) => {
        const r = resellerById.get(Number(a.reseller_id));
        return {
          username: a.username,
          reseller_id: Number(a.reseller_id),
          reseller_role: a.reseller_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
          reseller_name: r?.name || '-',
          profile_id: Number(a.profile_id),
          profile_name: a.profile_name || '-',
          profile_display_name: a.profile_display_name || a.profile_name || '-',
          batch_code: a.batch_code || '-',
          unit_price: Number(a.unit_price || 0),
          unit_cost: Number(a.unit_cost || 0),
          status: a.final_status || 'EXPIRED',
          primary_expired_reason: a.primary_expired_reason || null,
          first_used_at: a.first_used_at,
          used_total_bytes: Number(a.used_upload_bytes || 0) + Number(a.used_download_bytes || 0),
          used_uptime_seconds: Number(a.used_uptime_seconds || 0),
        };
      });

    const allCardsByUser = new Map();
    for (const c of [...liveCards, ...archCards]) {
      allCardsByUser.set(c.username, c);
    }

    // 1. Sessions & Data Consumption in Period
    const allSessions = [...this.radacct_history, ...this.radacct_archive];
    let totalUploadBytes = 0;
    let totalDownloadBytes = 0;
    let totalSessions = 0;
    let totalSessionSeconds = 0;
    const uniqueSessionUsers = new Set();
    const dayConsumptionMap = new Map();
    const nasMap = new Map();
    const userSessionBytesMap = new Map();

    for (const s of allSessions) {
      const startDk = toLocalDayKey(s.acctstarttime);
      const stopDk = toLocalDayKey(s.acctstoptime);
      const overlaps =
        (startDk >= range.dateFrom && startDk <= range.dateTo) ||
        (stopDk && stopDk >= range.dateFrom && stopDk <= range.dateTo) ||
        (s.acctstoptime === null && range.includesToday && startDk <= range.dateTo);
      if (!overlaps) continue;
      if (nasIp && String(s.nasipaddress) !== nasIp) continue;

      const meta = allCardsByUser.get(s.username);
      if (resellerId && (!meta || meta.reseller_id !== resellerId)) continue;
      if (profileId && (!meta || meta.profile_id !== profileId)) continue;

      const up = Number(s.acctinputoctets || 0);
      const down = Number(s.acctoutputoctets || 0);
      const tot = up + down;
      const secs = Number(s.acctsessiontime || 0);
      const dk = stopDk || startDk;
      const nIp = String(s.nasipaddress || 'غير معروف');

      totalUploadBytes += up;
      totalDownloadBytes += down;
      totalSessions += 1;
      totalSessionSeconds += secs;
      if (s.username) {
        uniqueSessionUsers.add(s.username);
        userSessionBytesMap.set(s.username, (userSessionBytesMap.get(s.username) || 0) + tot);
      }

      if (dk) {
        const curDay = dayConsumptionMap.get(dk) || { upload: 0, download: 0, total: 0, sessions: 0 };
        curDay.upload += up;
        curDay.download += down;
        curDay.total += tot;
        curDay.sessions += 1;
        dayConsumptionMap.set(dk, curDay);
      }

      const curNas = nasMap.get(nIp) || {
        nas_ip: nIp,
        nas_name: nasNameMap.get(nIp) || nIp,
        sessions_count: 0,
        users: new Set(),
        upload_bytes: 0,
        download_bytes: 0,
        total_bytes: 0,
      };
      curNas.sessions_count += 1;
      if (s.username) curNas.users.add(s.username);
      curNas.upload_bytes += up;
      curNas.download_bytes += down;
      curNas.total_bytes += tot;
      nasMap.set(nIp, curNas);
    }

    const totalBytes = totalUploadBytes + totalDownloadBytes;
    const nasUserFilterSet = nasIp ? uniqueSessionUsers : null;

    // 2. Filtered cards & batches
    const filteredCards = [...liveCards, ...archCards].filter((c) => {
      if (resellerId && c.reseller_id !== resellerId) return false;
      if (profileId && c.profile_id !== profileId) return false;
      return true;
    });
    const activatedInRange = filteredCards.filter((c) => {
      if (!c.first_used_at) return false;
      if (nasUserFilterSet && !nasUserFilterSet.has(c.username)) return false;
      return inCurrentRange(c.first_used_at);
    });
    const activatedInPrev = filteredCards.filter((c) => {
      if (!c.first_used_at) return false;
      if (nasUserFilterSet && !nasUserFilterSet.has(c.username)) return false;
      return inPrevRange(c.first_used_at);
    });

    const filteredBatches = this.voucher_batches.filter((b) => {
      if (resellerId && Number(b.reseller_id) !== resellerId) return false;
      if (profileId && Number(b.profile_id) !== profileId) return false;
      return true;
    });
    const batchesInRange = filteredBatches.filter((b) => inCurrentRange(b.created_at));
    const batchesInPrev = filteredBatches.filter((b) => inPrevRange(b.created_at));

    // 3. Deposits
    const depositByReseller = new Map();
    let depositsTotal = 0;
    for (const tx of this.reseller_transactions) {
      if (tx.type !== 'DEPOSIT') continue;
      if (resellerId && Number(tx.reseller_id) !== resellerId) continue;
      if (!inCurrentRange(tx.created_at)) continue;
      const amt = Number(tx.amount || 0);
      depositsTotal += amt;
      depositByReseller.set(Number(tx.reseller_id), (depositByReseller.get(Number(tx.reseller_id)) || 0) + amt);
    }

    // 4. KPIs & Breakdowns
    let cardsCount = 0;
    let retailSales = 0;
    let wholesaleTotal = 0;
    let adminRevenue = 0;
    let resellerMargin = 0;
    let prevCardsCount = 0;
    let prevRetailSales = 0;
    let prevAdminRevenue = 0;
    let activeCardsCount = 0;
    let expiredCardsCount = 0;
    const expiryMix = { DATA: 0, VALIDITY: 0, TIME: 0, OTHER: 0 };

    const profileMap = new Map();
    const daySalesMap = new Map();

    const addProfileRow = (pid, pName, pDisplay, uPrice, uCost) => {
      let entry = profileMap.get(pid);
      if (!entry) {
        entry = {
          profile_id: pid,
          profile_name: pName,
          profile_display_name: pDisplay,
          cards_count: 0,
          unit_price: uPrice,
          unit_cost: uCost,
          retail_sales: 0,
          wholesale_total: 0,
          admin_revenue: 0,
          reseller_margin: 0,
          total_bytes: 0,
          active_count: 0,
          expired_count: 0,
          expired_by_data: 0,
          expired_by_validity: 0,
          expired_by_time: 0,
        };
        profileMap.set(pid, entry);
      }
      return entry;
    };

    if (mode === 'activated') {
      for (const c of activatedInRange) {
        const isSuperCard = c.reseller_role === 'SUPER_ADMIN';
        const rSales = c.unit_price;
        const wTotal = c.unit_cost;
        const aRev = isSuperCard ? c.unit_price : c.unit_cost;
        const rMargin = isSuperCard ? 0 : Math.max(0, c.unit_price - c.unit_cost);
        const cardBytes = userSessionBytesMap.has(c.username)
          ? userSessionBytesMap.get(c.username)
          : c.used_total_bytes;

        cardsCount += 1;
        retailSales += rSales;
        wholesaleTotal += wTotal;
        adminRevenue += aRev;
        resellerMargin += rMargin;
        if (c.status === 'ACTIVE') activeCardsCount += 1;
        if (c.status === 'EXPIRED') {
          expiredCardsCount += 1;
          const rk = c.primary_expired_reason || 'OTHER';
          if (Object.prototype.hasOwnProperty.call(expiryMix, rk)) expiryMix[rk] += 1;
        }

        const pEntry = addProfileRow(c.profile_id, c.profile_name, c.profile_display_name, c.unit_price, c.unit_cost);
        pEntry.cards_count += 1;
        pEntry.retail_sales += rSales;
        pEntry.wholesale_total += wTotal;
        pEntry.admin_revenue += aRev;
        pEntry.reseller_margin += rMargin;
        pEntry.total_bytes += Number(cardBytes || 0);
        if (c.status === 'ACTIVE') pEntry.active_count += 1;
        if (c.status === 'EXPIRED') {
          pEntry.expired_count += 1;
          if (c.primary_expired_reason === 'DATA') pEntry.expired_by_data += 1;
          else if (c.primary_expired_reason === 'VALIDITY') pEntry.expired_by_validity += 1;
          else if (c.primary_expired_reason === 'TIME') pEntry.expired_by_time += 1;
        }

        const dk = toLocalDayKey(c.first_used_at);
        if (dk) {
          const dEntry = daySalesMap.get(dk) || { cards_count: 0, retail_sales: 0, admin_revenue: 0, reseller_margin: 0 };
          dEntry.cards_count += 1;
          dEntry.retail_sales += rSales;
          dEntry.admin_revenue += aRev;
          dEntry.reseller_margin += rMargin;
          daySalesMap.set(dk, dEntry);
        }
      }

      for (const c of activatedInPrev) {
        const isSuperCard = c.reseller_role === 'SUPER_ADMIN';
        prevCardsCount += 1;
        prevRetailSales += c.unit_price;
        prevAdminRevenue += isSuperCard ? c.unit_price : c.unit_cost;
      }
    } else {
      for (const b of batchesInRange) {
        const p = profileById.get(Number(b.profile_id));
        const r = resellerById.get(Number(b.reseller_id));
        const qty = Number(b.quantity || 0);
        const uPrice = Number(b.unit_price ?? b.price ?? p?.price ?? 0);
        const uCost = Number(b.unit_cost ?? p?.cost_price ?? 0);
        const rSales = Number(b.total_price ?? (uPrice * qty));
        const wTotal = Number(b.total_cost ?? (uCost * qty));
        const isSuperBatch = r?.role === 'SUPER_ADMIN';
        const aRev = isSuperBatch ? rSales : wTotal;
        const rMargin = isSuperBatch ? 0 : Math.max(0, rSales - wTotal);

        cardsCount += qty;
        retailSales += rSales;
        wholesaleTotal += wTotal;
        adminRevenue += aRev;
        resellerMargin += rMargin;

        const pEntry = addProfileRow(Number(b.profile_id), p?.name || '-', b.profile_display_name || p?.display_name || '-', uPrice, uCost);
        pEntry.cards_count += qty;
        pEntry.retail_sales += rSales;
        pEntry.wholesale_total += wTotal;
        pEntry.admin_revenue += aRev;
        pEntry.reseller_margin += rMargin;

        const dk = toLocalDayKey(b.created_at);
        if (dk) {
          const dEntry = daySalesMap.get(dk) || { cards_count: 0, retail_sales: 0, admin_revenue: 0, reseller_margin: 0 };
          dEntry.cards_count += qty;
          dEntry.retail_sales += rSales;
          dEntry.admin_revenue += aRev;
          dEntry.reseller_margin += rMargin;
          daySalesMap.set(dk, dEntry);
        }
      }

      for (const b of batchesInPrev) {
        const p = profileById.get(Number(b.profile_id));
        const r = resellerById.get(Number(b.reseller_id));
        const qty = Number(b.quantity || 0);
        const uPrice = Number(b.unit_price ?? b.price ?? p?.price ?? 0);
        const rSales = Number(b.total_price ?? (uPrice * qty));
        const wTotal = Number(b.total_cost || 0);
        const isSuperBatch = r?.role === 'SUPER_ADMIN';
        prevCardsCount += qty;
        prevRetailSales += rSales;
        prevAdminRevenue += isSuperBatch ? rSales : wTotal;
      }

      for (const c of activatedInRange) {
        if (c.status === 'ACTIVE') activeCardsCount += 1;
        if (c.status === 'EXPIRED') {
          expiredCardsCount += 1;
          const rk = c.primary_expired_reason || 'OTHER';
          if (Object.prototype.hasOwnProperty.call(expiryMix, rk)) expiryMix[rk] += 1;
        }
      }
    }

    const byProfile = Array.from(profileMap.values())
      .map((p) => ({
        ...p,
        share_pct: cardsCount > 0 ? Number(((p.cards_count / cardsCount) * 100).toFixed(1)) : 0,
        retail_sales: Number(p.retail_sales.toFixed(2)),
        wholesale_total: Number(p.wholesale_total.toFixed(2)),
        admin_revenue: Number(p.admin_revenue.toFixed(2)),
        reseller_margin: Number(p.reseller_margin.toFixed(2)),
        avg_bytes_per_card: p.cards_count > 0 ? Math.round(p.total_bytes / p.cards_count) : 0,
      }))
      .sort((a, b) => b.retail_sales - a.retail_sales || b.cards_count - a.cards_count);

    const byDay = [];
    const fromParts = range.dateFrom.split('-').map(Number);
    const toParts = range.dateTo.split('-').map(Number);
    const curDayCursor = new Date(fromParts[0], fromParts[1] - 1, fromParts[2]);
    const endDayCursor = new Date(toParts[0], toParts[1] - 1, toParts[2]);
    let safety = 0;
    while (curDayCursor <= endDayCursor && safety < 366) {
      safety++;
      const dk = `${curDayCursor.getFullYear()}-${pad2(curDayCursor.getMonth() + 1)}-${pad2(curDayCursor.getDate())}`;
      const sDay = daySalesMap.get(dk) || { cards_count: 0, retail_sales: 0, admin_revenue: 0, reseller_margin: 0 };
      const cDay = dayConsumptionMap.get(dk) || { upload: 0, download: 0, total: 0, sessions: 0 };
      byDay.push({
        date: dk,
        cards_count: sDay.cards_count,
        retail_sales: Number(sDay.retail_sales.toFixed(2)),
        admin_revenue: Number(sDay.admin_revenue.toFixed(2)),
        reseller_margin: Number(sDay.reseller_margin.toFixed(2)),
        upload_bytes: cDay.upload,
        download_bytes: cDay.download,
        total_bytes: cDay.total,
        sessions_count: cDay.sessions,
      });
      curDayCursor.setDate(curDayCursor.getDate() + 1);
    }

    let byReseller = [];
    if (isSuper) {
      const unusedByRes = new Map();
      for (const c of liveCards) {
        if (profileId && c.profile_id !== profileId) continue;
        if (c.status === 'UNUSED') {
          unusedByRes.set(c.reseller_id, (unusedByRes.get(c.reseller_id) || 0) + 1);
        }
      }
      const genByRes = new Map();
      for (const b of batchesInRange) {
        const rid = Number(b.reseller_id);
        genByRes.set(rid, (genByRes.get(rid) || 0) + Number(b.quantity || 0));
      }
      const actStatsByRes = new Map();
      for (const c of activatedInRange) {
        const rid = Number(c.reseller_id);
        const cur = actStatsByRes.get(rid) || { activated: 0, retail: 0, wholesale: 0, margin: 0 };
        cur.activated += 1;
        cur.retail += c.unit_price;
        cur.wholesale += c.unit_cost;
        cur.margin += c.reseller_role === 'SUPER_ADMIN' ? 0 : Math.max(0, c.unit_price - c.unit_cost);
        actStatsByRes.set(rid, cur);
      }
      byReseller = this.resellers
        .filter((r) => !resellerId || Number(r.id) === resellerId)
        .map((r) => {
          const rid = Number(r.id);
          const act = actStatsByRes.get(rid) || { activated: 0, retail: 0, wholesale: 0, margin: 0 };
          return {
            reseller_id: rid,
            name: r.name,
            username: r.username,
            role: r.role,
            generated_cards: genByRes.get(rid) || 0,
            activated_cards: act.activated,
            unused_inventory: unusedByRes.get(rid) || 0,
            retail_sales: Number(act.retail.toFixed(2)),
            wholesale_total: Number(act.wholesale.toFixed(2)),
            reseller_margin: Number(act.margin.toFixed(2)),
            deposits: Number((depositByReseller.get(rid) || 0).toFixed(2)),
            balance: Number(r.balance || 0),
          };
        });
    }

    const byNas = Array.from(nasMap.values())
      .map((n) => ({
        nas_ip: n.nas_ip,
        nas_name: n.nas_name,
        sessions_count: n.sessions_count,
        unique_users: n.users.size,
        upload_bytes: n.upload_bytes,
        download_bytes: n.download_bytes,
        total_bytes: n.total_bytes,
      }))
      .sort((a, b) => b.total_bytes - a.total_bytes);

    const recentActivatedCards = activatedInRange
      .slice()
      .sort((a, b) => new Date(b.first_used_at).getTime() - new Date(a.first_used_at).getTime())
      .slice(0, 50)
      .map((c) => ({
        username: c.username,
        profile_display_name: c.profile_display_name,
        reseller_name: c.reseller_name,
        unit_price: c.unit_price,
        unit_cost: c.unit_cost,
        status: c.status,
        primary_expired_reason: c.primary_expired_reason,
        first_used_at: c.first_used_at,
        used_total_bytes: userSessionBytesMap.has(c.username) ? userSessionBytesMap.get(c.username) : c.used_total_bytes,
      }));

    const calcGrowthPct = (cur, prev) => {
      if (prev <= 0) return cur > 0 ? 100 : 0;
      return Number((((cur - prev) / prev) * 100).toFixed(1));
    };

    return {
      period: {
        preset: range.preset,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        prevDateFrom: range.prevDateFrom,
        prevDateTo: range.prevDateTo,
        spanDays: range.spanDays,
      },
      mode,
      actorRole: actor.role,
      kpis: {
        cardsCount,
        activeCardsCount,
        expiredCardsCount,
        retailSales: Number(retailSales.toFixed(2)),
        wholesaleTotal: Number(wholesaleTotal.toFixed(2)),
        adminRevenue: Number(adminRevenue.toFixed(2)),
        resellerMargin: Number(resellerMargin.toFixed(2)),
        resellerProfit: Number(Math.max(0, retailSales - wholesaleTotal).toFixed(2)),
        depositsTotal: Number(depositsTotal.toFixed(2)),
        avgCardPrice: cardsCount > 0 ? Number((retailSales / cardsCount).toFixed(2)) : 0,
        totalBytes,
        uploadBytes: totalUploadBytes,
        downloadBytes: totalDownloadBytes,
        totalSessions,
        uniqueUsersCount: uniqueSessionUsers.size,
        totalSessionSeconds,
        avgBytesPerCard: cardsCount > 0 ? Math.round(totalBytes / cardsCount) : 0,
        salesGrowthPct: calcGrowthPct(retailSales, prevRetailSales),
        revenueGrowthPct: calcGrowthPct(adminRevenue, prevAdminRevenue),
        cardsGrowthPct: calcGrowthPct(cardsCount, prevCardsCount),
        prevRetailSales: Number(prevRetailSales.toFixed(2)),
        prevCardsCount,
        expiryMix,
      },
      byProfile,
      byDay,
      byReseller,
      byNas,
      recentActivatedCards,
      availableNas: this.nas.map((n) => ({ nasname: n.nasname, shortname: n.shortname || n.nasname })),
    };
  }

  _enrichTemplate(tpl) {
    const profile = tpl.default_profile_id
      ? this.profiles_meta.find((p) => p.id === Number(tpl.default_profile_id))
      : null;
    const reseller = tpl.reseller_id
      ? this.resellers.find((r) => r.id === Number(tpl.reseller_id))
      : null;
    return {
      ...tpl,
      profile_display_name: profile?.display_name || null,
      reseller_name: reseller?.name || null,
    };
  }

  getTemplates(actor) {
    const isSuper = actor?.role === 'SUPER_ADMIN';
    const list = isSuper
      ? this.voucher_templates
      : this.voucher_templates.filter((t) => t.reseller_id === null || Number(t.reseller_id) === Number(actor.id));
    return list
      .slice()
      .sort((a, b) => Number(b.is_default) - Number(a.is_default) || b.id - a.id)
      .map((t) => this._enrichTemplate(t));
  }

  getTemplateById(id, actor) {
    const tpl = this.voucher_templates.find((t) => t.id === Number(id));
    if (!tpl) {
      const err = new Error('القالب غير موجود');
      err.statusCode = 404;
      throw err;
    }
    if (actor?.role !== 'SUPER_ADMIN' && tpl.reseller_id !== null && Number(tpl.reseller_id) !== Number(actor.id)) {
      const err = new Error('غير مصرح لك بالوصول إلى هذا القالب');
      err.statusCode = 403;
      throw err;
    }
    return this._enrichTemplate(tpl);
  }

  createTemplate(data, actor) {
    const name = String(data.name || '').trim();
    if (!name) {
      const err = new Error('اسم القالب مطلوب');
      err.statusCode = 400;
      throw err;
    }
    const mode = data.mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY';
    const layout = data.layout && typeof data.layout === 'object' ? data.layout : createDefaultTemplateLayout(mode);
    const defaultProfileId =
      data.default_profile_id && Number(data.default_profile_id) > 0 ? Number(data.default_profile_id) : null;
    const isSuper = actor?.role === 'SUPER_ADMIN';
    const resellerId = isSuper
      ? data.reseller_id && Number(data.reseller_id) > 0
        ? Number(data.reseller_id)
        : null
      : Number(actor.id);
    const isDefault = isSuper && Boolean(data.is_default);

    if (isDefault) {
      this.voucher_templates.forEach((t) => {
        if (t.reseller_id === null) t.is_default = false;
      });
    }
    if (defaultProfileId !== null) {
      this.voucher_templates.forEach((t) => {
        if (t.default_profile_id === defaultProfileId && t.reseller_id === resellerId) {
          t.default_profile_id = null;
        }
      });
    }

    const now = new Date().toISOString();
    const record = {
      id: this.nextId(),
      name,
      mode,
      image_path: data.image_path || null,
      image_width: data.image_width ? Number(data.image_width) : null,
      image_height: data.image_height ? Number(data.image_height) : null,
      layout: JSON.parse(JSON.stringify(layout)),
      default_profile_id: defaultProfileId,
      reseller_id: resellerId,
      is_default: isDefault,
      created_at: now,
      updated_at: now,
    };
    this.voucher_templates.push(record);
    return this._enrichTemplate(record);
  }

  updateTemplate(id, data, actor) {
    const tpl = this.voucher_templates.find((t) => t.id === Number(id));
    if (!tpl) {
      const err = new Error('القالب غير موجود');
      err.statusCode = 404;
      throw err;
    }
    const isSuper = actor?.role === 'SUPER_ADMIN';
    if (!isSuper && (tpl.reseller_id === null || Number(tpl.reseller_id) !== Number(actor.id))) {
      const err = new Error('غير مصرح لك بتعديل هذا القالب');
      err.statusCode = 403;
      throw err;
    }

    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) {
        const err = new Error('اسم القالب مطلوب');
        err.statusCode = 400;
        throw err;
      }
      tpl.name = name;
    }
    if (data.mode !== undefined) {
      tpl.mode = data.mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY';
    }
    let previousImagePath = null;
    if (data.image_path !== undefined) {
      const nextPath = data.image_path || null;
      if (tpl.image_path && nextPath !== tpl.image_path) {
        previousImagePath = tpl.image_path;
      }
      tpl.image_path = nextPath;
    }
    if (data.image_width !== undefined) tpl.image_width = data.image_width ? Number(data.image_width) : null;
    if (data.image_height !== undefined) tpl.image_height = data.image_height ? Number(data.image_height) : null;
    if (data.layout !== undefined && typeof data.layout === 'object') {
      tpl.layout = JSON.parse(JSON.stringify(data.layout));
    }
    if (data.default_profile_id !== undefined) {
      const nextProfId =
        data.default_profile_id && Number(data.default_profile_id) > 0 ? Number(data.default_profile_id) : null;
      if (nextProfId !== null) {
        this.voucher_templates.forEach((other) => {
          if (other.id !== tpl.id && other.default_profile_id === nextProfId && other.reseller_id === tpl.reseller_id) {
            other.default_profile_id = null;
          }
        });
      }
      tpl.default_profile_id = nextProfId;
    }
    if (isSuper && data.is_default !== undefined) {
      const nextDef = Boolean(data.is_default);
      if (nextDef) {
        this.voucher_templates.forEach((other) => {
          if (other.id !== tpl.id && other.reseller_id === null) other.is_default = false;
        });
      }
      tpl.is_default = nextDef;
    }
    tpl.updated_at = new Date().toISOString();
    return { template: this._enrichTemplate(tpl), previousImagePath };
  }

  deleteTemplate(id, actor) {
    const idx = this.voucher_templates.findIndex((t) => t.id === Number(id));
    if (idx === -1) {
      const err = new Error('القالب غير موجود');
      err.statusCode = 404;
      throw err;
    }
    const tpl = this.voucher_templates[idx];
    const isSuper = actor?.role === 'SUPER_ADMIN';
    if (!isSuper && (tpl.reseller_id === null || Number(tpl.reseller_id) !== Number(actor.id))) {
      const err = new Error('غير مصرح لك بحذف هذا القالب');
      err.statusCode = 403;
      throw err;
    }
    this.voucher_templates.splice(idx, 1);
    return { success: true, deletedImagePath: tpl.image_path || null };
  }

  duplicateTemplate(id, options = {}, actor) {
    const source = this.getTemplateById(id, actor);
    const cloneName = String(options.name || `${source.name} (نسخة)`).trim();
    const isSuper = actor?.role === 'SUPER_ADMIN';
    return this.createTemplate(
      {
        name: cloneName,
        mode: source.mode,
        image_path: options.image_path !== undefined ? options.image_path : source.image_path,
        image_width: options.image_width !== undefined ? options.image_width : source.image_width,
        image_height: options.image_height !== undefined ? options.image_height : source.image_height,
        layout: source.layout,
        default_profile_id: null,
        reseller_id: isSuper ? source.reseller_id : Number(actor.id),
        is_default: false,
      },
      actor
    );
  }
}

const store = new RadiusEngine();

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-actor-id, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  });
  res.end(JSON.stringify(payload));
}

function parseBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        chunks.length = 0;
        req.pause();
        const err = new Error('حجم البيانات المرسلة يتجاوز الحد المسموح به');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(bodyStr ? JSON.parse(bodyStr) : {});
      } catch {
        resolve({});
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

const TEMPLATE_IMAGE_MIME_MAP = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

function detectImageMagicExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'webp';
  }
  return null;
}

function saveTemplateImageDataUrl(dataUrl) {
  const str = String(dataUrl || '').trim();
  const commaIdx = str.indexOf(',');
  if (commaIdx === -1) {
    const err = new Error('صيغة الصورة غير مدعومة. المسموح: PNG أو JPG أو WebP فقط');
    err.statusCode = 400;
    throw err;
  }
  const header = str.slice(0, commaIdx).toLowerCase();
  if (!header.startsWith('data:image/') || !header.endsWith(';base64')) {
    const err = new Error('صيغة الصورة غير مدعومة. المسموح: PNG أو JPG أو WebP فقط');
    err.statusCode = 400;
    throw err;
  }

  const base64Clean = str.slice(commaIdx + 1).replace(/\s+/g, '');
  const buffer = Buffer.from(base64Clean, 'base64');

  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
    const err = new Error('حجم صورة القالب يجب ألا يتجاوز 10 ميجابايت');
    err.statusCode = 400;
    throw err;
  }

  const detectedExt = detectImageMagicExt(buffer);
  if (!detectedExt) {
    const err = new Error('محتوى ملف الصورة غير صالح. يرجى رفع صورة PNG أو JPG أو WebP حقيقية');
    err.statusCode = 400;
    throw err;
  }

  const filename = `${randomUUID()}.${detectedExt}`;
  try {
    fs.mkdirSync(UPLOADS_TEMPLATES_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOADS_TEMPLATES_DIR, filename), buffer);
  } catch (e) {
    const err = new Error(
      `تعذر حفظ صورة القالب في المجلد uploads/templates — تحقق من صلاحيات الكتابة: ${e.code || e.message}`
    );
    err.statusCode = 500;
    throw err;
  }
  return `/uploads/templates/${filename}`;
}

function copyTemplateImageFile(imagePath) {
  if (!imagePath || !String(imagePath).startsWith('/uploads/templates/')) return null;
  const base = path.basename(String(imagePath));
  if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(base)) return null;
  const src = path.join(UPLOADS_TEMPLATES_DIR, base);
  if (!fs.existsSync(src)) return null;
  const ext = path.extname(base).toLowerCase();
  const newName = `${randomUUID()}${ext}`;
  fs.copyFileSync(src, path.join(UPLOADS_TEMPLATES_DIR, newName));
  return `/uploads/templates/${newName}`;
}

function deleteTemplateImageFile(imagePath) {
  if (!imagePath || !String(imagePath).startsWith('/uploads/templates/')) return;
  const base = path.basename(String(imagePath));
  if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(base)) return;
  const target = path.join(UPLOADS_TEMPLATES_DIR, base);
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch {
    // Ignore file cleanup errors
  }
}

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RadiusPro — نظام إدارة شبكات MikroTik Hotspot & FreeRADIUS 3.x</title>
  <script src="/vendor/qrcode.js"></script>
  <style id="dynamic-print-page-style"></style>
  <style>
    :root {
      --bg: #f1f5f9;
      --card: #ffffff;
      --sidebar: #0f172a;
      --sidebar-hover: #1e293b;
      --primary: #4f46e5;
      --primary-hover: #4338ca;
      --emerald: #059669;
      --emerald-bg: #ecfdf5;
      --red: #dc2626;
      --red-bg: #fef2f2;
      --amber: #d97706;
      --amber-bg: #fffbeb;
      --text: #0f172a;
      --muted: #64748b;
      --border: #e2e8f0;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      max-width: 100%;
      overflow-x: hidden;
      overflow-x: clip;
    }
    body {
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      min-height: 100vh;
      direction: rtl;
    }
    body.no-scroll { overflow: hidden; }
    /* Sidebar */
    .sidebar {
      width: 275px;
      background: var(--sidebar);
      color: #f8fafc;
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
      position: sticky;
      top: 0;
      height: 100vh;
      overflow-y: auto;
      box-shadow: -4px 0 15px rgba(0,0,0,0.08);
    }
    .sidebar-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.55);
      backdrop-filter: blur(2px);
      z-index: 1190;
    }
    .sidebar-backdrop.open { display: block; }
    .sidebar-close-btn { display: none; }
    .menu-toggle-btn { display: none; }
    .brand {
      padding: 20px;
      border-bottom: 1px solid #1e293b;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand-icon {
      width: 42px;
      height: 42px;
      border-radius: 12px;
      background: var(--primary);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      flex-shrink: 0;
      box-shadow: 0 4px 12px rgba(79,70,229,0.4);
    }
    .brand h1 { font-size: 18px; font-weight: 800; color: #fff; }
    .brand p { font-size: 11px; color: #94a3b8; margin-top: 2px; }
    .nav { padding: 14px 12px; flex: 1; display: flex; flex-direction: column; gap: 5px; }
    .nav-btn {
      width: 100%;
      background: transparent;
      border: none;
      color: #cbd5e1;
      padding: 11px 14px;
      border-radius: 11px;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      text-align: right;
      transition: all 0.15s;
      font-family: inherit;
    }
    .nav-btn:hover { background: var(--sidebar-hover); color: #fff; }
    .nav-btn.active {
      background: var(--primary);
      color: #fff;
      box-shadow: 0 4px 12px rgba(79,70,229,0.35);
    }
    .badge {
      background: #10b981;
      color: #022c22;
      font-size: 11px;
      font-weight: 800;
      padding: 2px 8px;
      border-radius: 99px;
    }
    .badge-indigo {
      background: #818cf8;
      color: #1e1b4b;
      font-size: 11px;
      font-weight: 800;
      padding: 2px 8px;
      border-radius: 99px;
    }
    .rbac-box {
      margin: 12px;
      padding: 12px;
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 14px;
    }
    .rbac-box label {
      display: block;
      font-size: 11.5px;
      font-weight: 700;
      color: #818cf8;
      margin-bottom: 6px;
    }
    .rbac-box select {
      width: 100%;
      background: #0f172a;
      color: #fff;
      border: 1px solid #475569;
      padding: 7px 10px;
      border-radius: 9px;
      font-size: 12px;
      font-family: inherit;
    }
    .rbac-balance {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid #334155;
      display: flex;
      justify-content: space-between;
      font-size: 12px;
    }
    .main-wrap { flex: 1; display: flex; flex-direction: column; min-width: 0; width: 100%; }
    .topbar {
      background: #fff;
      border-bottom: 1px solid var(--border);
      padding: 14px 26px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }
    .topbar-start {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }
    .topbar-actions {
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
    }
    .topbar h2 { font-size: 19px; font-weight: 800; color: #1e293b; }
    .topbar p { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .status-pill {
      background: var(--emerald-bg);
      color: #065f46;
      border: 1px solid #a7f3d0;
      padding: 6px 12px;
      border-radius: 10px;
      font-size: 12px;
      font-weight: 700;
    }
    .content { padding: 22px 26px; flex: 1; overflow-y: auto; min-width: 0; }
    /* 5 Flexible Clickable KPI Cards */
    .kpi-grid-5 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .kpi-card {
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 16px 18px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
      position: relative;
      user-select: none;
    }
    .kpi-card:hover {
      transform: translateY(-3px);
      box-shadow: 0 10px 20px -5px rgba(79, 70, 229, 0.14);
      border-color: #818cf8;
    }
    .kpi-label { font-size: 12px; font-weight: 700; color: var(--muted); }
    .kpi-val { font-size: 26px; font-weight: 800; margin-top: 5px; color: #0f172a; }
    .kpi-sub { font-size: 11px; color: var(--muted); margin-top: 4px; }
    .kpi-link-hint {
      font-size: 10px;
      font-weight: 700;
      color: var(--primary);
      margin-top: 5px;
      display: inline-block;
    }
    .kpi-icon {
      width: 48px;
      height: 48px;
      border-radius: 14px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 22px;
      flex-shrink: 0;
    }
    .grid-3 { display: grid; grid-template-columns: 2fr 1fr; gap: 18px; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
    .grid-2-form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .grid-2 > *, .grid-3 > *, .grid-2-form > *, .card { min-width: 0; }
    @media (max-width: 1100px) {
      .grid-3, .grid-2 { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px 20px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.03);
      margin-bottom: 18px;
    }
    .card-title {
      font-size: 15px;
      font-weight: 800;
      color: #1e293b;
      padding-bottom: 11px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .toolbar-controls {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    .search-input {
      padding: 8px 12px;
      border: 1px solid #cbd5e1;
      border-radius: 9px;
      font-size: 12.5px;
      width: 230px;
      max-width: 100%;
      font-family: inherit;
    }
    .filter-select {
      padding: 8px 10px;
      border: 1px solid #cbd5e1;
      border-radius: 9px;
      font-size: 12.5px;
      max-width: 100%;
      font-family: inherit;
      background: #fff;
    }
    /* Charts with Numbers on Top */
    .chart-scroll {
      width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      padding-bottom: 4px;
    }
    .chart-bars {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 10px;
      min-width: 480px;
      height: 215px;
      align-items: end;
      padding: 24px 6px 8px;
      border-bottom: 1px solid var(--border);
    }
    .chart-legend {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
      font-size: 12px;
      color: #475569;
    }
    .bar-col {
      display: flex;
      flex-direction: column;
      align-items: center;
      height: 100%;
      justify-content: flex-end;
      gap: 5px;
    }
    .bar-pair {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      height: 150px;
    }
    .bar-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
      height: 100%;
    }
    .bar-num {
      font-size: 9.5px;
      font-weight: 800;
      margin-bottom: 3px;
      white-space: nowrap;
    }
    .bar-dl { width: 17px; background: var(--primary); border-radius: 5px 5px 0 0; min-height: 4px; }
    .bar-ul { width: 17px; background: #f59e0b; border-radius: 5px 5px 0 0; min-height: 4px; }
    .bar-peak { width: 22px; background: #10b981; border-radius: 5px 5px 0 0; min-height: 4px; }
    .bar-gb { width: 18px; background: #6366f1; border-radius: 5px 5px 0 0; min-height: 4px; }
    /* Forms & Buttons */
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 12px; }
    .field { margin-bottom: 11px; }
    .field label { display: block; font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 4px; }
    .field input, .field select {
      width: 100%;
      padding: 8px 11px;
      border: 1px solid #cbd5e1;
      border-radius: 9px;
      font-size: 13px;
      font-family: inherit;
      background: #fff;
    }
    .btn {
      border: none;
      border-radius: 9px;
      padding: 8px 14px;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
      font-family: inherit;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      transition: all 0.15s;
    }
    .btn:hover { opacity: 0.92; }
    .btn-xs { padding: 4px 8px; font-size: 11px; border-radius: 7px; }
    .btn-primary { background: var(--primary); color: #fff; }
    .btn-emerald { background: var(--emerald); color: #fff; }
    .btn-amber { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }
    .btn-amber:hover { background: #f59e0b; color: #fff; }
    .btn-danger { background: var(--red-bg); color: var(--red); border: 1px solid #fecaca; }
    .btn-danger:hover { background: var(--red); color: #fff; }
    .btn-light { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
    .btn-block { width: 100%; padding: 11px; font-size: 13.5px; }
    /* Filter Pills */
    .filter-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill-btn {
      background: #f1f5f9;
      color: #475569;
      border: 1px solid #cbd5e1;
      padding: 6px 13px;
      border-radius: 99px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      font-family: inherit;
    }
    .pill-btn.active {
      background: var(--primary);
      color: #fff;
      border-color: var(--primary);
    }
    /* Tables */
    .table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .print-preview-bar {
      background: #1e1b4b;
      color: #fff;
      padding: 12px 16px;
      border-radius: 12px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    .tx-row {
      padding: 10px 12px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 12px;
    }
    .profile-head-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 12px;
    }
    .profile-attrs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .profile-attrs .tag {
      max-width: 100%;
      word-break: break-all;
      white-space: normal;
    }
    .reseller-topup-box {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    table { width: 100%; border-collapse: collapse; text-align: right; font-size: 12.5px; }
    th {
      background: #f8fafc;
      color: #475569;
      font-size: 11.5px;
      font-weight: 800;
      padding: 11px 12px;
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }
    td { padding: 10px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
    tr:hover td { background: #f8fafc; }
    .mono { font-family: Consolas, Monaco, monospace; }
    .user-link {
      font-family: Consolas, Monaco, monospace;
      font-weight: 800;
      color: #4338ca;
      background: #eef2ff;
      border: 1px solid #c7d2fe;
      padding: 3px 9px;
      border-radius: 7px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      text-decoration: none;
    }
    .user-link:hover { background: #4338ca; color: #fff; }
    .tag {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 700;
    }
    .tag-indigo { background: #eef2ff; color: #4338ca; border: 1px solid #c7d2fe; }
    .tag-emerald { background: var(--emerald-bg); color: #065f46; border: 1px solid #a7f3d0; }
    .tag-amber { background: var(--amber-bg); color: #92400e; border: 1px solid #fde68a; }
    .tag-red { background: var(--red-bg); color: #991b1b; border: 1px solid #fecaca; }
    .action-group { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    /* Smart Reset Inline Dropdown */
    .reset-wrap { position: relative; display: inline-block; }
    .reset-menu {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      background: #fff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      box-shadow: 0 10px 25px rgba(0,0,0,0.15);
      z-index: 10050;
      min-width: 210px;
      max-width: calc(100vw - 24px);
      padding: 5px;
    }
    .reset-menu.open { display: block; }
    .reset-item {
      display: block;
      width: 100%;
      text-align: right;
      background: none;
      border: none;
      padding: 7px 10px;
      font-size: 11.5px;
      font-weight: 700;
      color: #1e293b;
      border-radius: 7px;
      cursor: pointer;
      font-family: inherit;
    }
    .reset-item:hover { background: #eef2ff; color: var(--primary); }
    /* MikroTik User Manager Style User Details Modal */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.6);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 9999;
      padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .um-modal {
      background: #f0f0f0;
      border: 2px solid #64748b;
      border-radius: 8px;
      width: 100%;
      max-width: 680px;
      max-height: 92vh;
      max-height: 94dvh;
      display: flex;
      flex-direction: column;
      box-shadow: 0 25px 50px rgba(0,0,0,0.35);
      overflow: hidden;
    }
    .um-header {
      background: #6e7a8a;
      color: #fff;
      padding: 9px 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 800;
      font-size: 15px;
    }
    .um-close {
      background: #475569;
      color: #fff;
      border: 1px solid #cbd5e1;
      width: 26px;
      height: 26px;
      border-radius: 4px;
      cursor: pointer;
      font-weight: 900;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .um-body {
      padding: 12px 16px;
      overflow-y: auto;
      flex: 1;
      font-size: 13px;
      color: #111827;
    }
    .um-section { margin-bottom: 10px; }
    .um-sec-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 800;
      font-size: 13px;
      color: #1e293b;
      cursor: pointer;
      padding: 4px 0;
      user-select: none;
    }
    .um-sec-title::after {
      content: "";
      flex: 1;
      height: 1px;
      background: #94a3b8;
      margin-right: 8px;
    }
    .um-sec-content { padding: 6px 14px 4px; }
    .um-row {
      display: grid;
      grid-template-columns: 165px 1fr;
      align-items: center;
      gap: 10px;
      margin-bottom: 6px;
    }
    .um-label {
      text-align: left;
      font-weight: 700;
      color: #1e293b;
      font-size: 12.5px;
    }
    .um-val {
      font-weight: 600;
      color: #0f172a;
      font-size: 13px;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .um-input {
      width: 100%;
      padding: 5px 8px;
      border: 1px solid #94a3b8;
      background: #fff;
      font-size: 13.5px;
      font-family: Consolas, monospace;
      font-weight: 700;
    }
    .um-footer {
      background: #e2e8f0;
      border-top: 1px solid #94a3b8;
      padding: 10px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    /* Toast (floats above modals) */
    #toast-box {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 20000;
      margin: 0;
      width: auto;
      max-width: min(680px, 92vw);
      padding: 11px 16px;
      border-radius: 11px;
      font-size: 13px;
      font-weight: 700;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.25);
      display: none;
    }
    /* Pagination, Multi-Select & Bulk Action Bar */
    .pill-count {
      display: inline-block;
      margin-right: 4px;
      padding: 1px 6px;
      border-radius: 99px;
      background: rgba(15, 23, 42, 0.08);
      color: inherit;
      font-size: 10.5px;
      font-weight: 800;
      font-family: Consolas, Monaco, monospace;
    }
    .pill-btn.active .pill-count {
      background: rgba(255, 255, 255, 0.22);
      color: #fff;
    }
    .cards-checkbox {
      width: 16px;
      height: 16px;
      cursor: pointer;
      accent-color: var(--primary);
      vertical-align: middle;
    }
    tr.row-selected td { background: #eef2ff !important; }
    .cards-bulk-bar {
      display: none;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      position: sticky;
      top: 10px;
      z-index: 40;
      background: linear-gradient(135deg, #1e1b4b, #312e81);
      color: #fff;
      padding: 10px 14px;
      border-radius: 12px;
      margin-bottom: 10px;
      box-shadow: 0 10px 24px -6px rgba(30, 27, 75, 0.35);
    }
    .cards-bulk-bar.open { display: flex; }
    .bulk-bar-info {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 13px;
      font-weight: 800;
    }
    .bulk-bar-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .bulk-bar-actions .btn { font-size: 12px; padding: 6px 11px; }
    .bulk-clear-btn {
      background: rgba(255, 255, 255, 0.14);
      color: #e2e8f0;
      border: 1px solid rgba(255, 255, 255, 0.25);
    }
    .bulk-clear-btn:hover { background: rgba(255, 255, 255, 0.24); color: #fff; }
    .select-all-banner {
      display: none;
      align-items: center;
      justify-content: center;
      gap: 8px;
      flex-wrap: wrap;
      background: #eef2ff;
      color: #312e81;
      border: 1px solid #c7d2fe;
      border-radius: 10px;
      padding: 8px 14px;
      margin-bottom: 10px;
      font-size: 12.5px;
      font-weight: 700;
    }
    .select-all-banner.open { display: flex; }
    .select-all-link {
      background: #4f46e5;
      color: #fff;
      border: none;
      border-radius: 7px;
      padding: 4px 10px;
      font-size: 11.5px;
      font-weight: 800;
      cursor: pointer;
      font-family: inherit;
    }
    .select-all-link:hover { background: #4338ca; }
    #cards-table-wrap.is-loading {
      opacity: 0.55;
      pointer-events: none;
      transition: opacity 0.15s ease;
    }
    .pagination-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-size: 12.5px;
      color: #475569;
    }
    .pg-controls {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .pg-btn {
      background: #f8fafc;
      color: #334155;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      font-family: inherit;
      min-width: 32px;
    }
    .pg-btn:hover:not(:disabled) { background: #eef2ff; border-color: #818cf8; color: #4338ca; }
    .pg-btn.active { background: var(--primary); color: #fff; border-color: var(--primary); }
    .pg-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .pg-jump-wrap {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      margin-right: 6px;
      font-size: 12px;
    }
    .pg-jump-input {
      width: 56px;
      padding: 4px 7px;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      font-size: 12px;
      font-family: Consolas, monospace;
      text-align: center;
    }
    /* Smart Bulk Confirmation & Cleanup Modal */
    .confirm-card {
      background: #fff;
      border-radius: 16px;
      border: 1px solid var(--border);
      width: 100%;
      max-width: 490px;
      box-shadow: 0 25px 50px rgba(15, 23, 42, 0.32);
      overflow: hidden;
    }
    .confirm-head {
      padding: 14px 18px;
      background: #f8fafc;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 800;
      font-size: 15px;
      color: #0f172a;
    }
    .confirm-body {
      padding: 16px 18px;
      font-size: 13px;
      color: #334155;
      line-height: 1.6;
    }
    .confirm-foot {
      padding: 12px 18px;
      background: #f8fafc;
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      flex-wrap: wrap;
    }
    .stat-chips-row {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      margin: 10px 0;
    }
    .stat-chip {
      padding: 4px 10px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 800;
      border: 1px solid transparent;
    }
    .warn-box {
      background: #fffbeb;
      border: 1px solid #fde68a;
      color: #92400e;
      border-radius: 10px;
      padding: 10px 12px;
      margin-top: 10px;
      font-size: 12.5px;
      font-weight: 700;
    }
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 10px;
      font-size: 12.5px;
      font-weight: 700;
      color: #1e293b;
      cursor: pointer;
    }
    /* Printable A4 Sheet & Custom Template Engine */
    .a4-sheet {
      background: #fff;
      width: 210mm;
      margin: 0 auto 24px;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      box-sizing: border-box;
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.06);
    }
    .a4-grid {
      display: grid;
      width: 100%;
      box-sizing: border-box;
    }
    .tpl-card-cell {
      position: relative;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .tpl-card {
      container-type: inline-size;
      position: relative;
      overflow: hidden;
      box-sizing: border-box;
      background: #fff;
      user-select: none;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .tpl-card-bg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: fill;
      z-index: 1;
      pointer-events: none;
    }
    .tpl-el {
      position: absolute;
      z-index: 2;
      display: flex;
      align-items: center;
      overflow: hidden;
      line-height: 1.1;
      box-sizing: border-box;
      white-space: nowrap;
    }
    .tpl-qr-box {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      overflow: hidden;
    }
    .tpl-qr-box svg {
      width: 100%;
      height: 100%;
      max-width: 100%;
      max-height: 100%;
      display: block;
    }
    .crop-mark {
      position: absolute;
      width: 2.2mm;
      height: 2.2mm;
      pointer-events: none;
      z-index: 5;
    }
    .cm-tl { top: -0.6mm; left: -0.6mm; border-top: 0.35mm solid #64748b; border-left: 0.35mm solid #64748b; }
    .cm-tr { top: -0.6mm; right: -0.6mm; border-top: 0.35mm solid #64748b; border-right: 0.35mm solid #64748b; }
    .cm-bl { bottom: -0.6mm; left: -0.6mm; border-bottom: 0.35mm solid #64748b; border-left: 0.35mm solid #64748b; }
    .cm-br { bottom: -0.6mm; right: -0.6mm; border-bottom: 0.35mm solid #64748b; border-right: 0.35mm solid #64748b; }

    /* Template Picker Cards */
    .tpl-picker-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
      gap: 10px;
      margin-bottom: 12px;
    }
    .tpl-thumb-card {
      border: 2px solid #e2e8f0;
      border-radius: 12px;
      padding: 8px;
      background: #f8fafc;
      cursor: pointer;
      transition: all 0.15s ease;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .tpl-thumb-card:hover { border-color: #818cf8; background: #fff; }
    .tpl-thumb-card.active {
      border-color: #4f46e5;
      background: #eef2ff;
      box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.14);
    }
    .tpl-thumb-preview {
      height: 58px;
      border-radius: 8px;
      background: #fff;
      border: 1px solid #cbd5e1;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      color: #64748b;
    }
    .tpl-thumb-preview img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .tpl-thumb-actions {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
      margin-top: auto;
    }

    /* Visual Template Studio Modal */
    .studio-modal {
      width: min(1220px, 100%);
      max-height: 94vh;
      background: #fff;
      border-radius: 16px;
      border: 1px solid #cbd5e1;
      box-shadow: 0 24px 60px rgba(15, 23, 42, 0.35);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .studio-header {
      background: #0f172a;
      color: #fff;
      padding: 12px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .studio-body {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.95fr);
      overflow: hidden;
      flex: 1;
      min-height: 480px;
    }
    .studio-canvas-pane {
      background: #e2e8f0;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow: auto;
      align-items: center;
    }
    .studio-toolbar {
      width: 100%;
      background: #fff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 8px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 12px;
    }
    .studio-stage-wrap {
      flex: 1;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: auto;
      padding: 16px;
    }
    .studio-stage-box {
      position: relative;
      box-shadow: 0 14px 35px rgba(15, 23, 42, 0.2);
      border-radius: 4px;
      background: #fff;
    }
    .studio-el {
      position: absolute;
      z-index: 3;
      cursor: move;
      border: 1.5px dashed rgba(79, 70, 229, 0.65);
      background: rgba(79, 70, 229, 0.06);
      box-sizing: border-box;
      display: flex;
      align-items: center;
    }
    .studio-el.selected {
      border: 2px solid #4f46e5;
      background: rgba(79, 70, 229, 0.12);
      box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.25);
      z-index: 4;
    }
    .resize-handle {
      position: absolute;
      width: 10px;
      height: 10px;
      background: #4f46e5;
      border: 1.5px solid #fff;
      border-radius: 50%;
      z-index: 6;
      display: none;
    }
    .studio-el.selected .resize-handle { display: block; }
    .resize-handle.nw { top: -5px; left: -5px; cursor: nwse-resize; }
    .resize-handle.ne { top: -5px; right: -5px; cursor: nesw-resize; }
    .resize-handle.sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
    .resize-handle.se { bottom: -5px; right: -5px; cursor: nwse-resize; }
    .snap-guide-v, .snap-guide-h {
      position: absolute;
      z-index: 5;
      pointer-events: none;
      display: none;
    }
    .snap-guide-v { top: 0; bottom: 0; left: 50%; width: 1px; border-left: 1px dashed #ef4444; }
    .snap-guide-h { left: 0; right: 0; top: 50%; height: 1px; border-top: 1px dashed #ef4444; }
    .studio-inspector {
      border-right: 1px solid #e2e8f0;
      background: #fff;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .studio-tabs {
      display: flex;
      border-bottom: 1px solid #e2e8f0;
      background: #f8fafc;
    }
    .studio-tab-btn {
      flex: 1;
      border: none;
      background: transparent;
      padding: 10px 8px;
      font-weight: 700;
      font-size: 12px;
      color: #475569;
      cursor: pointer;
      border-bottom: 2px solid transparent;
    }
    .studio-tab-btn.active {
      color: #4f46e5;
      background: #fff;
      border-bottom-color: #4f46e5;
    }
    .studio-tab-pane {
      padding: 12px 14px;
      overflow-y: auto;
      flex: 1;
    }
    .el-list-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      margin-bottom: 5px;
      cursor: pointer;
      font-size: 12px;
      background: #f8fafc;
    }
    .el-list-row.active {
      border-color: #4f46e5;
      background: #eef2ff;
      font-weight: 700;
    }
    .studio-footer {
      padding: 10px 16px;
      border-top: 1px solid #e2e8f0;
      background: #f8fafc;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .mini-sheet-box {
      background: #fff;
      border: 1px solid #cbd5e1;
      padding: 10px;
      border-radius: 8px;
      display: grid;
      gap: 4px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
    }
    @media (max-width: 960px) {
      .studio-body { grid-template-columns: 1fr; overflow-y: auto; }
      .studio-inspector { border-right: none; border-top: 1px solid #e2e8f0; max-height: 420px; }
    }
    .voucher-grid-40 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    .voucher-grid-30 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
    .v-card {
      border: 1px dashed #64748b;
      border-radius: 6px;
      padding: 5px 7px;
      height: 26.8mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      font-size: 10px;
      background: #fff;
      overflow: hidden;
    }
    .v-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 2px;
      font-weight: 800;
    }
    .v-price { background: #0f172a; color: #fff; padding: 1px 5px; border-radius: 4px; font-size: 9px; }
    .v-body { display: flex; align-items: center; justify-content: space-between; gap: 4px; margin: auto 0; }
    .v-pin {
      font-family: Consolas, monospace;
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 1px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      text-align: center;
      padding: 2px 4px;
      margin-top: 2px;
    }
    .v-foot {
      display: flex;
      justify-content: space-between;
      font-size: 8px;
      color: #64748b;
      border-top: 1px solid #f1f5f9;
      padding-top: 2px;
    }
    /* Responsive Breakpoints (Tablets, Phones & Small Screens) */
    @media (max-width: 1024px) {
      .sidebar {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        height: 100vh;
        height: 100dvh;
        width: min(290px, 84vw);
        z-index: 1200;
        transform: translateX(100%);
        transition: transform 0.25s ease;
        box-shadow: -8px 0 28px rgba(0,0,0,0.28);
      }
      .sidebar.open { transform: translateX(0); }
      .menu-toggle-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 40px;
        height: 40px;
        flex-shrink: 0;
        border-radius: 10px;
        border: 1px solid var(--border);
        background: #f8fafc;
        color: #0f172a;
        font-size: 20px;
        cursor: pointer;
      }
      .sidebar-close-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        margin-right: auto;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #1e293b;
        color: #f8fafc;
        font-size: 16px;
        cursor: pointer;
        flex-shrink: 0;
      }
      .topbar { padding: 12px 16px; }
      .content { padding: 16px; }
    }
    @media screen and (max-width: 900px) {
      .voucher-grid-40, .voucher-grid-30 { grid-template-columns: repeat(2, 1fr); }
      .v-card { height: auto; min-height: 27mm; }
    }
    @media (max-width: 640px) {
      .topbar { padding: 10px 12px; gap: 10px; }
      .topbar h2 { font-size: 15.5px; line-height: 1.35; }
      .topbar p { font-size: 11px; }
      .topbar-actions { width: 100%; justify-content: space-between; gap: 8px; }
      .status-pill {
        flex: 1 1 auto;
        text-align: center;
        font-size: 11px;
        padding: 6px 10px;
        white-space: normal;
        word-break: break-word;
      }
      .content { padding: 12px; }
      #toast-box { top: 10px; font-size: 12px; padding: 10px 12px; }
      .card { padding: 14px; border-radius: 14px; margin-bottom: 14px; }
      .card-title { font-size: 14px; gap: 8px; }
      .kpi-grid-5 { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
      .kpi-card { padding: 12px; border-radius: 14px; gap: 8px; }
      .kpi-card > div:first-child { min-width: 0; }
      .kpi-label { font-size: 11px; }
      .kpi-val { font-size: 20px !important; word-break: break-word; }
      .kpi-sub { font-size: 10.5px; }
      .kpi-icon { width: 38px; height: 38px; border-radius: 11px; font-size: 18px; }
      .toolbar-controls { width: 100%; }
      .search-input, .filter-select { width: 100%; flex: 1 1 100%; font-size: 16px; }
      .field input, .field select, .um-input, .rbac-box select { font-size: 16px; }
      #simulate-btn { width: 100%; }
      .pill-btn { padding: 5px 10px; font-size: 11.5px; }
      th, td { padding: 8px 9px; font-size: 12px; }
      .action-group { min-width: 215px; }
      .grid-2-form { grid-template-columns: 1fr; }
      .reseller-topup-box { width: 100%; }
      .reseller-topup-box input { flex: 1 1 100px; width: auto !important; font-size: 16px; }
      .modal-backdrop { padding: 8px; }
      .um-header { padding: 9px 12px; font-size: 14px; }
      .um-body { padding: 10px 12px; font-size: 12.5px; }
      .um-sec-content { padding: 6px 4px 4px; }
      .um-row { grid-template-columns: 1fr; gap: 3px; margin-bottom: 10px; }
      .um-label { text-align: right; font-size: 11.5px; color: #475569; }
      .um-footer { padding: 8px 10px; gap: 8px; }
      .um-footer > div { width: 100%; }
      .um-footer .btn { flex: 1 1 auto; }
      #mikrotik-script-box { font-size: 11px !important; padding: 10px !important; }
    }
    @media screen and (max-width: 480px) {
      .voucher-grid-40, .voucher-grid-30 { grid-template-columns: 1fr; }
    }
    @media (max-width: 390px) {
      .kpi-grid-5 { grid-template-columns: 1fr; }
    }
    @media print {
      .sidebar, .sidebar-backdrop, .menu-toggle-btn, .sidebar-close-btn, .topbar, .no-print, #toast-box, .modal-backdrop { display: none !important; }
      body { background: #fff; display: block !important; overflow: visible !important; }
      .content { padding: 0 !important; overflow: visible !important; }
      #print-preview-container, #print-preview-container * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      .a4-sheet {
        border: none !important;
        margin: 0 auto !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        page-break-after: always;
        break-after: page;
      }
      .a4-sheet:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      body.calibration-print-mode .a4-sheet:not(:first-of-type) { display: none !important; }
      body.calibration-print-mode .tpl-card-cell:not(:first-child) { display: none !important; }
      body.report-print-mode section:not(#tab-reports) { display: none !important; }
      body.report-print-mode #tab-reports { display: block !important; }
      body.report-print-mode .report-print-header { display: block !important; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 2px solid #0f172a; }
      body.report-print-mode .card { box-shadow: none !important; break-inside: avoid; border: 1px solid #cbd5e1 !important; }
      body.report-print-mode .kpi-grid-5 { grid-template-columns: repeat(5, 1fr) !important; gap: 8px !important; }
      .voucher-grid-40 { grid-template-columns: repeat(4, 1fr) !important; }
      .voucher-grid-30 { grid-template-columns: repeat(3, 1fr) !important; }
    }
    .report-print-header { display: none; }
  </style>
</head>
<body>
  <!-- Mobile/Tablet Sidebar Backdrop -->
  <div class="sidebar-backdrop" id="sidebar-backdrop" onclick="closeSidebar()"></div>

  <!-- Sidebar -->
  <aside class="sidebar" id="sidebar">
    <div class="brand">
      <div class="brand-icon">📡</div>
      <div>
        <h1>RadiusPro ISP</h1>
        <p>MikroTik & FreeRADIUS 3.x</p>
      </div>
      <button type="button" class="sidebar-close-btn" onclick="closeSidebar()" aria-label="إغلاق القائمة">✕</button>
    </div>

    <nav class="nav">
      <button class="nav-btn active" onclick="switchTab('dashboard')" id="nav-dashboard">
        <span>📊 لوحة القيادة والإحصائيات</span>
      </button>
      <button class="nav-btn" onclick="switchTab('reports')" id="nav-reports">
        <span>📈 التقارير والمبيعات</span>
      </button>
      <button class="nav-btn" onclick="switchTab('cards')" id="nav-cards">
        <span>🗂️ الكروت والمستخدمين</span>
        <span class="badge-indigo" id="nav-cards-badge">0</span>
      </button>
      <button class="nav-btn" onclick="switchTab('sessions')" id="nav-sessions">
        <span>🟢 المتصلون الآن (Live CoA)</span>
        <span class="badge" id="nav-sessions-badge">0</span>
      </button>
      <button class="nav-btn" onclick="switchTab('vouchers')" id="nav-vouchers">
        <span>🎟️ توليد وطباعة الكروت (A4)</span>
      </button>
      <button class="nav-btn" onclick="switchTab('profiles')" id="nav-profiles">
        <span>⚡ الباقات والسرعات (Profiles)</span>
      </button>
      <button class="nav-btn" onclick="switchTab('resellers')" id="nav-resellers">
        <span>👥 الموزعون والأرصدة (RBAC)</span>
      </button>
      <button class="nav-btn" onclick="switchTab('radius_db')" id="nav-radius_db">
        <span>🗄️ فاحص جداول FreeRADIUS</span>
      </button>
    </nav>

    <div class="rbac-box">
      <label>🔐 تبديل الحساب لتجربة الصلاحيات (RBAC):</label>
      <select id="actor-select" onchange="changeActor(this.value)"></select>
      <div class="rbac-balance">
        <span style="color:#94a3b8">الرصيد المتاح:</span>
        <strong style="color:#34d399" id="actor-balance">0 ر.ي</strong>
      </div>
    </div>
  </aside>

  <!-- Main Content -->
  <div class="main-wrap">
    <header class="topbar">
      <div class="topbar-start">
        <button type="button" class="menu-toggle-btn" id="menu-toggle-btn" onclick="toggleSidebar()" aria-label="فتح القائمة" aria-expanded="false">☰</button>
        <div style="min-width:0;">
          <h2 id="page-title">لوحة القيادة ومؤشرات الأداء اللحظية</h2>
          <p id="page-subtitle">متصل بمحرك FreeRADIUS 3.x وجداول radcheck / radacct / radgroupreply</p>
        </div>
      </div>
      <div class="topbar-actions">
        <span class="status-pill" id="system-status-pill">⏳ جاري فحص الاتصال بالسيرفر...</span>
        <button class="btn btn-light" onclick="refreshAll()">🔄 تحديث البيانات</button>
      </div>
    </header>

    <div id="toast-box"></div>

    <main class="content">
      <!-- ================================================================= -->
      <!-- TAB 1: DASHBOARD (5 Clickable Cards + 2 Detailed Charts)          -->
      <!-- ================================================================= -->
      <section id="tab-dashboard">
        <div class="kpi-grid-5" id="kpi-cards"></div>

        <!-- Two Charts Row: Traffic (with numbers) + Peak Users & Consumption -->
        <div class="grid-2">
          <div class="card">
            <div class="card-title">
              <span>📈 حركة الترافيك الحية على راوترات MikroTik (بالأرقام Mbps)</span>
              <span class="tag tag-indigo">تحديث مباشر من radacct</span>
            </div>
            <div class="chart-scroll">
              <div class="chart-bars" id="traffic-chart"></div>
            </div>
            <div class="chart-legend">
              <div>
                <span style="margin-left:16px;">🟦 التحميل (Download Mbps)</span>
                <span>🟧 الرفع (Upload Mbps)</span>
              </div>
              <span class="mono" id="traffic-peak-label" style="font-weight:700; color:#4f46e5;">الذروة الحالية: 0 Mbps</span>
            </div>
          </div>

          <div class="card">
            <div class="card-title">
              <span>🔥 أوقات الذروة: عدد المتصلين والاستهلاك العام (GB)</span>
              <span class="tag tag-emerald">تحليل ساعات الذروة</span>
            </div>
            <div class="chart-scroll">
              <div class="chart-bars" id="peak-chart"></div>
            </div>
            <div class="chart-legend">
              <div>
                <span style="margin-left:16px;">🟩 عدد المتصلين (مشترك)</span>
                <span>🟪 الاستهلاك الكلي (GB)</span>
              </div>
              <span id="peak-hour-label" style="font-weight:700; color:#059669;">ساعة الذروة: -</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>🎟️ أحدث دفعات الكروت المولّدة</span>
            <button class="btn btn-primary btn-xs" onclick="switchTab('vouchers')">+ توليد دفعة جديدة</button>
          </div>
          <div id="recent-batches-list" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap:12px;"></div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 1B: REPORTS, SALES, PROFITS & CONSUMPTION ANALYTICS           -->
      <!-- ================================================================= -->
      <section id="tab-reports" style="display:none;">
        <div class="report-print-header">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div>
              <h2 style="font-size:18px; font-weight:800; color:#0f172a;">تقرير المبيعات والأرباح واستهلاك الرصيد — RadiusPro ISP</h2>
              <div id="rep-print-meta" style="font-size:12px; color:#475569; margin-top:4px;"></div>
            </div>
            <div style="font-size:11px; color:#64748b;" id="rep-print-time"></div>
          </div>
        </div>

        <div class="card no-print">
          <div class="card-title" style="margin-bottom:12px;">
            <span>📈 فلاتر التقارير المالية واستهلاك الرصيد</span>
            <div style="display:flex; flex-wrap:wrap; gap:8px;">
              <button type="button" class="btn btn-light btn-xs" onclick="loadReports()">🔄 تحديث التقرير</button>
              <button type="button" class="btn btn-emerald btn-xs" onclick="exportReportCsv()">📥 تصدير CSV (Excel)</button>
              <button type="button" class="btn btn-primary btn-xs" onclick="printReport()">🖨️ طباعة A4</button>
            </div>
          </div>

          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:12px;">
            <span style="font-size:12px; font-weight:800; color:#475569;">الفترة:</span>
            <div class="filter-pills" id="rep-preset-pills">
              <button type="button" class="pill-btn active" data-preset="today" onclick="setReportPreset('today')">اليوم</button>
              <button type="button" class="pill-btn" data-preset="yesterday" onclick="setReportPreset('yesterday')">أمس</button>
              <button type="button" class="pill-btn" data-preset="last7" onclick="setReportPreset('last7')">آخر 7 أيام</button>
              <button type="button" class="pill-btn" data-preset="this_month" onclick="setReportPreset('this_month')">هذا الشهر</button>
              <button type="button" class="pill-btn" data-preset="last_month" onclick="setReportPreset('last_month')">الشهر الماضي</button>
              <button type="button" class="pill-btn" data-preset="custom" onclick="setReportPreset('custom')">مخصص</button>
            </div>

            <span style="font-size:12px; font-weight:800; color:#475569; margin-right:8px;">مصدر المبيعات:</span>
            <div class="filter-pills" id="rep-mode-pills">
              <button type="button" class="pill-btn active" data-mode="activated" onclick="setReportMode('activated')">⚡ المبيعات الفعلية (تفعيل الكروت)</button>
              <button type="button" class="pill-btn" data-mode="batches" onclick="setReportMode('batches')">📦 إصدار الدفعات (الجملة)</button>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap:10px; align-items:end;">
            <div>
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">من تاريخ</label>
              <input type="date" id="rep-date-from" class="filter-select" style="width:100%;" onchange="onReportCustomDateChange()" />
            </div>
            <div>
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">إلى تاريخ</label>
              <input type="date" id="rep-date-to" class="filter-select" style="width:100%;" onchange="onReportCustomDateChange()" />
            </div>
            <div>
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">الباقة (نوع الكرت)</label>
              <select id="rep-profile" class="filter-select" style="width:100%;" onchange="loadReports()">
                <option value="ALL">جميع الباقات</option>
              </select>
            </div>
            <div id="rep-reseller-wrap">
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">الموزع</label>
              <select id="rep-reseller" class="filter-select" style="width:100%;" onchange="loadReports()">
                <option value="ALL">جميع الموزعين</option>
              </select>
            </div>
            <div>
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">الراوتر (NAS)</label>
              <select id="rep-nas" class="filter-select" style="width:100%;" onchange="loadReports()">
                <option value="ALL">جميع الراوترات</option>
              </select>
            </div>
            <div>
              <label style="display:block; font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">مصاريف الفترة (اختياري ر.ي)</label>
              <input type="number" id="rep-expenses" class="filter-select" style="width:100%;" min="0" step="100" value="0" placeholder="0" oninput="renderReports()" />
            </div>
          </div>
        </div>

        <div class="kpi-grid-5" id="reports-kpi-cards"></div>

        <div class="grid-2">
          <div class="card">
            <div class="card-title">
              <span>📊 المبيعات والاستهلاك اليومي خلال الفترة</span>
              <span class="tag tag-indigo" id="rep-period-badge">-</span>
            </div>
            <div class="chart-scroll">
              <div class="chart-bars" id="rep-daily-chart"></div>
            </div>
            <div class="chart-legend">
              <div>
                <span style="margin-left:16px;">🟩 المبيعات اليومية (ر.ي)</span>
                <span>🟦 الاستهلاك (GB)</span>
              </div>
              <span id="rep-chart-peak" style="font-weight:700; color:#4f46e5;">-</span>
            </div>
          </div>

          <div class="card">
            <div class="card-title">
              <span>🎟️ توزيع المبيعات والأرباح حسب نوع الكرت (الباقة)</span>
              <span class="tag tag-emerald" id="rep-profiles-total-tag">0 باقة</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>الباقة / النوع</th>
                    <th>العدد</th>
                    <th>النسبة</th>
                    <th>المبيعات</th>
                    <th>الربح / الإدارة</th>
                    <th>الاستهلاك</th>
                    <th>كفاءة الانتهاء</th>
                  </tr>
                </thead>
                <tbody id="rep-by-profile-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>📅 التفصيل اليومي (المبيعات والأرباح والاستهلاك يوم بيوم)</span>
            <span class="tag tag-amber" id="rep-days-count-tag">0 يوم</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>التاريخ</th>
                  <th>عدد الكروت</th>
                  <th>إجمالي المبيعات</th>
                  <th>الربح / دخل الإدارة</th>
                  <th>الاستهلاك الكلي</th>
                  <th>التحميل ↓</th>
                  <th>الرفع ↑</th>
                  <th>الجلسات</th>
                </tr>
              </thead>
              <tbody id="rep-by-day-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="card" id="rep-by-reseller-card">
          <div class="card-title">
            <span>👥 أداء الموزعين والمخزون والتحصيل خلال الفترة</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>الموزع / نقطة البيع</th>
                  <th>مولّدة</th>
                  <th>مفعّلة</th>
                  <th>مخزون متاح</th>
                  <th>المبيعات (بيع)</th>
                  <th>الجملة (تكلفة)</th>
                  <th>ربح الموزع</th>
                  <th>الإيداعات</th>
                  <th>الرصيد الحالي</th>
                </tr>
              </thead>
              <tbody id="rep-by-reseller-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-title">
              <span>📡 استهلاك الراوترات (NAS Routers)</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>الراوتر (NAS)</th>
                    <th>الجلسات</th>
                    <th>المشتركين</th>
                    <th>التحميل ↓</th>
                    <th>الرفع ↑</th>
                    <th>الإجمالي</th>
                  </tr>
                </thead>
                <tbody id="rep-by-nas-tbody"></tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-title">
              <span>🕒 أحدث الكروت المفعّلة في الفترة (أعلى 50)</span>
            </div>
            <div class="table-wrap" style="max-height:360px; overflow-y:auto;">
              <table>
                <thead>
                  <tr>
                    <th>الكرت</th>
                    <th>الباقة</th>
                    <th>السعر</th>
                    <th>الاستهلاك</th>
                    <th>الحالة</th>
                    <th>وقت التفعيل</th>
                  </tr>
                </thead>
                <tbody id="rep-recent-cards-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 2: ALL CARDS & USERS DIRECTORY (Pagination, Filters & Bulk)   -->
      <!-- ================================================================= -->
      <section id="tab-cards" style="display:none;">
        <div class="card">
          <div class="card-title">
            <div>
              <span>🗂️ إدارة جميع الكروت والمستخدمين في النظام</span>
              <p style="font-size:12px; font-weight:400; color:#64748b; margin-top:3px;">
                اضغط على رقم الكرت لفتح نافذة <b>تفاصيل المستخدم (User Details)</b>، أو حدد عدة كروت لتنفيذ إجراءات جماعية دفعة واحدة (يدعم <b>Shift+Click</b> للتحديد السريع).
              </p>
            </div>
            <div class="toolbar-controls">
              <input
                type="text"
                id="cards-search"
                class="search-input"
                placeholder="🔍 بحث برقم الكرت أو MAC أو IP..."
                oninput="onCardsSearchInput()"
              />
              <select id="cards-profile-filter" class="filter-select" onchange="onCardsFilterChange()">
                <option value="ALL">جميع الباقات</option>
              </select>
              <select id="cards-batch-filter" class="filter-select" onchange="onCardsFilterChange()">
                <option value="ALL">جميع الدفعات</option>
              </select>
              <select id="cards-reseller-filter" class="filter-select" onchange="onCardsFilterChange()" style="display:none;">
                <option value="ALL">جميع الموزعين</option>
              </select>
              <select id="cards-sort-filter" class="filter-select" onchange="onCardsFilterChange()">
                <option value="newest">الأحدث أولاً</option>
                <option value="oldest">الأقدم أولاً</option>
                <option value="expires_asc">الأقرب للانتهاء</option>
                <option value="username_asc">ترتيب برقم الكرت</option>
              </select>
            </div>
          </div>

          <!-- Status Filter Pills + Page Size + Contextual Cleanup -->
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:14px;">
            <div class="filter-pills" id="cards-status-pills">
              <button class="pill-btn active" onclick="filterCardsByStatus('ALL')" data-status="ALL">الكل <span class="pill-count" id="pill-cnt-ALL">0</span></button>
              <button class="pill-btn" onclick="filterCardsByStatus('UNUSED')" data-status="UNUSED">🟦 المتاحة <span class="pill-count" id="pill-cnt-UNUSED">0</span></button>
              <button class="pill-btn" onclick="filterCardsByStatus('ACTIVE')" data-status="ACTIVE">🟩 النشطة <span class="pill-count" id="pill-cnt-ACTIVE">0</span></button>
              <button class="pill-btn" onclick="filterCardsByStatus('EXPIRED')" data-status="EXPIRED">🟧 المنتهية <span class="pill-count" id="pill-cnt-EXPIRED">0</span></button>
              <button class="pill-btn" onclick="filterCardsByStatus('DISABLED')" data-status="DISABLED">🟥 المعطلة <span class="pill-count" id="pill-cnt-DISABLED">0</span></button>
            </div>
            <div class="toolbar-controls">
              <button id="expired-cleanup-btn" class="btn btn-danger btn-xs" style="display:none;" onclick="openExpiredCleanupModal()">
                🧹 تنظيف الكروت المنتهية
              </button>
              <label style="font-size:12px; font-weight:700; color:#475569; display:inline-flex; align-items:center; gap:5px;">
                عرض بالصفحة:
                <select id="cards-limit-select" class="filter-select" style="padding:5px 8px; font-size:12px;" onchange="onCardsLimitChange(this.value)">
                  <option value="20">20</option>
                  <option value="50" selected>50</option>
                  <option value="100">100</option>
                  <option value="250">250</option>
                  <option value="500">500</option>
                  <option value="1000">1000</option>
                </select>
              </label>
              <span id="cards-count-label" style="font-size:12px; font-weight:800; color:#475569;"></span>
            </div>
          </div>

          <!-- Contextual Expired Reason Sub-Filters (Shown only in Expired tab) -->
          <div id="cards-expired-subfilters" style="display:none; align-items:center; flex-wrap:wrap; gap:8px; padding:10px 12px; margin-bottom:14px; background:#fff7ed; border:1px solid #fed7aa; border-radius:10px;">
            <span style="font-size:12px; font-weight:800; color:#9a3412;">تصفية المنتهية حسب السبب:</span>
            <div class="filter-pills" id="cards-expired-reason-pills">
              <button type="button" class="pill-btn active" onclick="filterExpiredByReason('ALL')" data-exp-reason="ALL">الكل <span class="pill-count" id="exp-cnt-ALL">0</span></button>
              <button type="button" class="pill-btn" onclick="filterExpiredByReason('TIME')" data-exp-reason="TIME">⏱️ انتهت ساعات الاستخدام <span class="pill-count" id="exp-cnt-TIME">0</span></button>
              <button type="button" class="pill-btn" onclick="filterExpiredByReason('VALIDITY')" data-exp-reason="VALIDITY">📅 انتهت الصلاحية <span class="pill-count" id="exp-cnt-VALIDITY">0</span></button>
              <button type="button" class="pill-btn" onclick="filterExpiredByReason('DATA')" data-exp-reason="DATA">📊 انتهى حجم البيانات <span class="pill-count" id="exp-cnt-DATA">0</span></button>
              <button type="button" class="pill-btn" id="exp-pill-OTHER" style="display:none;" onclick="filterExpiredByReason('OTHER')" data-exp-reason="OTHER">📌 أسباب أخرى <span class="pill-count" id="exp-cnt-OTHER">0</span></button>
            </div>
          </div>

          <!-- Contextual Bulk Actions Bar (Hidden until >= 1 card is selected) -->
          <div class="cards-bulk-bar" id="cards-bulk-bar">
            <div class="bulk-bar-info">
              <span id="bulk-selected-label">تم تحديد 0 كرت</span>
              <button class="btn btn-xs bulk-clear-btn" onclick="clearCardsSelection()">✕ إلغاء التحديد</button>
            </div>
            <div class="bulk-bar-actions">
              <button class="btn btn-danger" onclick="openBulkConfirm('delete')">🗑️ حذف المحدد</button>
              <button class="btn btn-amber" onclick="openBulkConfirm('disable')">🚫 تعطيل</button>
              <button class="btn btn-emerald" onclick="openBulkConfirm('enable')">✅ تمكين</button>
              <div class="reset-wrap">
                <button class="btn btn-light" onclick="toggleResetMenu('bulk-reset-menu', event)">🔄 تصفير ▾</button>
                <div class="reset-menu" id="bulk-reset-menu">
                  <button class="reset-item" onclick="openBulkConfirm('reset', 'DATA_TIME')">📊 تصفير الاستهلاك والوقت فقط</button>
                  <button class="reset-item" onclick="openBulkConfirm('reset', 'MAC_ONLY')">🔓 فك قفل الماك أدريس فقط</button>
                  <button class="reset-item" style="color:#dc2626;" onclick="openBulkConfirm('reset', 'FULL_RESET')">♻️ تصفير شامل وإعادة الكروت كجديدة</button>
                </div>
              </div>
              <button class="btn btn-light" onclick="openBulkConfirm('disconnect')">⛔ فصل (CoA)</button>
              <button class="btn btn-light" onclick="exportSelectedCardsCsv()">📥 تصدير CSV</button>
            </div>
          </div>

          <!-- Gmail-style Select All Matching Filter Banner -->
          <div class="select-all-banner" id="select-all-filtered-banner"></div>

          <div class="table-wrap" id="cards-table-wrap">
            <table>
              <thead>
                <tr>
                  <th style="width:36px; text-align:center;">
                    <input type="checkbox" id="cards-select-all" class="cards-checkbox" onchange="toggleSelectAllPage(this.checked)" title="تحديد / إلغاء تحديد الصفحة الحالية" />
                  </th>
                  <th>رقم الكرت / المستخدم</th>
                  <th>كلمة المرور</th>
                  <th>الباقة (Profile)</th>
                  <th>الحالة</th>
                  <th>الاستهلاك (الإجمالي / تحميل / رفع)</th>
                  <th>الوقت المستهلك</th>
                  <th>أول استخدام / الانتهاء</th>
                  <th>المودم / الأكسس بوينت (IP)</th>
                  <th>المالك</th>
                  <th>الإجراءات الخمسة</th>
                </tr>
              </thead>
              <tbody id="cards-tbody"></tbody>
            </table>
          </div>

          <div class="pagination-bar" id="cards-pagination-bar"></div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 3: LIVE ACTIVE SESSIONS (With Real Modem IP & 5 Actions)      -->
      <!-- ================================================================= -->
      <section id="tab-sessions" style="display:none;">
        <div class="card">
          <div class="card-title">
            <div>
              <span>📡 المتصلون الآن مباشر في جدول radacct</span>
              <p style="font-size:12px; font-weight:400; color:#64748b; margin-top:3px;">
                اضغط على رقم الكرت لعرض وتعديل تفاصيله الكاملة، أو استخدم أزرار الإجراءات الخمسة (فصل، تعطيل، تمكين، تصفير، حذف).
              </p>
            </div>
            <div class="toolbar-controls">
              <input
                type="text"
                id="session-search"
                class="search-input"
                placeholder="🔍 بحث بالكرت أو IP أو المودم أو MAC..."
                oninput="loadSessions()"
              />
              <button class="btn btn-primary" id="simulate-btn" onclick="simulateNewSession()">▶️ محاكاة دخول مشترك جديد</button>
            </div>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>المستخدم / الكرت</th>
                  <th>آي بي المشترك (IP)</th>
                  <th>الماك (callingstationid)</th>
                  <th>IP المودم / الأكسس بوينت المتصل منه</th>
                  <th>مدة الاتصال</th>
                  <th>الرفع (Upload)</th>
                  <th>التحميل (Download)</th>
                  <th>الإجمالي (رفع + تحميل)</th>
                  <th>الإجراءات التشغيلية (فصل / تعطيل / تمكين / تصفير / حذف)</th>
                </tr>
              </thead>
              <tbody id="sessions-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 4: BATCH VOUCHER GENERATOR & A4 40-CARD PRINT                 -->
      <!-- ================================================================= -->
      <section id="tab-vouchers" style="display:none;">
        <div class="grid-3 no-print">
          <div class="card">
            <div class="card-title">✨ توليد دفعة كروت جديدة (إدراج فوري في radcheck & radusergroup)</div>
            <div class="filter-pills" id="gen-mode-pills" style="margin-bottom:12px;">
              <button type="button" class="pill-btn active" data-gen-mode="RANDOM" onclick="setGenMode('RANDOM')">🎲 توليد دفعة عشوائية</button>
              <button type="button" class="pill-btn" data-gen-mode="CUSTOM" onclick="setGenMode('CUSTOM')">✍️ إنشاء كرت مخصص (اسم/رقم محدد)</button>
            </div>
            <form onsubmit="handleGenerateBatch(event)">
              <div class="form-grid" style="margin-bottom:10px;">
                <div class="field">
                  <label>الباقة / السرعة (Profile)</label>
                  <select id="gen-profile" onchange="onGenProfileChange()"></select>
                </div>
                <div class="field">
                  <label>نمط الكرت</label>
                  <select id="gen-type" onchange="onGenTypeChange()">
                    <option value="PIN_ONLY">كود موحد (Username = Password)</option>
                    <option value="USER_PASS">اسم مستخدم + كلمة مرور منفصلة</option>
                  </select>
                </div>
              </div>

              <div id="gen-random-fields" class="form-grid">
                <div class="field">
                  <label>عدد الكروت المطلوبة (Quantity)</label>
                  <input type="number" id="gen-qty" value="40" min="1" max="2000" required />
                </div>
                <div class="field">
                  <label>بادئة الكرت الاختيارية (Prefix)</label>
                  <input type="text" id="gen-prefix" value="77" maxlength="5" placeholder="مثال: 77 أو VIP" />
                </div>
                <div class="field">
                  <label>طول الكود الكلي (Length)</label>
                  <input type="number" id="gen-len" value="8" min="6" max="14" required />
                </div>
                <div class="field">
                  <label>تركيبة الكود (Charset)</label>
                  <select id="gen-charset">
                    <option value="NUMERIC">أرقام فقط (0-9)</option>
                    <option value="ALPHANUMERIC_UPPER">أحرف كبيرة وأرقام (بدون 0/O)</option>
                    <option value="ALPHANUMERIC_MIXED">أحرف كبيرة وصغيرة وأرقام</option>
                  </select>
                </div>
              </div>

              <div id="gen-custom-fields" style="display:none; background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:12px; margin-bottom:10px;">
                <div class="form-grid">
                  <div class="field">
                    <label>اسم المستخدم / رقم الكرت المطلوب</label>
                    <input type="text" id="gen-custom-username" dir="ltr" maxlength="64" placeholder="مثال: taha أو ahmed2026 أو 770123456" />
                    <div style="font-size:11px; color:#64748b; margin-top:3px;">أحرف إنجليزية وأرقام بدون مسافات (يقبل . _ - @)</div>
                  </div>
                  <div class="field">
                    <label>كلمة المرور (Password)</label>
                    <input type="text" id="gen-custom-password" dir="ltr" maxlength="64" placeholder="تلقائي = نفس اسم المستخدم" disabled />
                    <div id="gen-custom-pass-hint" style="font-size:11px; color:#64748b; margin-top:3px;">عند اختيار كود موحد تكون كلمة المرور مطابقة لاسم المستخدم</div>
                  </div>
                  <div class="field">
                    <label>عدد المستخدمين / الأجهزة المسموحة</label>
                    <input type="number" id="gen-custom-sim" min="1" max="200" placeholder="فارغ = حسب الباقة" />
                    <div id="gen-custom-sim-hint" style="font-size:11px; color:#4338ca; font-weight:700; margin-top:3px;">الافتراضي للباقة: 1 جهاز</div>
                  </div>
                  <div class="field">
                    <label>ملاحظات الاشتراك (اختياري)</label>
                    <input type="text" id="gen-custom-notes" maxlength="255" placeholder="مثال: اشتراك شهري - عائلي" />
                  </div>
                </div>
              </div>

              <button type="submit" id="gen-submit-btn" class="btn btn-primary btn-block" style="margin-top:8px;">
                ⚡ توليد الدفعة الآن وتجهيز صفحة الطباعة A4
              </button>
            </form>
          </div>

          <div class="card">
            <div class="card-title" style="justify-content:space-between;">
              <span>🎨 قوالب الطباعة والتخصيص المرن (A4)</span>
              <button type="button" class="btn btn-primary btn-xs" onclick="openTemplateStudio(null)">
                + قالب جديد / رفع صورة
              </button>
            </div>

            <div id="tpl-picker-list" class="tpl-picker-list"></div>

            <div id="tpl-quick-bar" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px; margin-bottom:10px;">
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
                <div style="font-size:12px; font-weight:800; color:#1e293b;">
                  القالب النشط: <span id="active-tpl-name" style="color:#4338ca;">-</span>
                </div>
                <span id="active-tpl-metrics" class="mono" style="font-size:11px; color:#64748b;"></span>
              </div>

              <div class="form-grid" style="gap:8px; margin-bottom:6px;">
                <div class="field" style="margin-bottom:0;">
                  <label>اتجاه الورقة (A4)</label>
                  <select id="quick-tpl-orientation" onchange="onQuickTemplateOptionChange()">
                    <option value="portrait">A4 طولي (Portrait)</option>
                    <option value="landscape">A4 عرضي (Landscape)</option>
                  </select>
                </div>
                <div class="field" style="margin-bottom:0; display:flex; align-items:flex-end;">
                  <label style="display:flex; align-items:center; gap:6px; margin:0; padding:8px 0; cursor:pointer;">
                    <input type="checkbox" id="quick-tpl-cutmarks" onchange="onQuickTemplateOptionChange()" style="width:16px; height:16px;" />
                    <span>إظهار علامات القص</span>
                  </label>
                </div>
              </div>

              <div class="field" style="margin-bottom:6px;">
                <label>رابط الدخول (لرمز QR التلقائي)</label>
                <input type="text" id="brand-url" dir="ltr" value="http://10.0.0.1/login.html?username={{username}}&password={{password}}" oninput="onQuickQrUrlInput()" />
                <div style="font-size:11px; color:#64748b; margin-top:3px;">يمكنك استخدام المتغيرات <span class="mono">{{username}}</span> و<span class="mono">{{password}}</span> داخل الرابط</div>
              </div>

              <div id="classic-brand-fields" style="display:none;">
                <div class="form-grid" style="gap:8px; margin-top:6px;">
                  <div class="field" style="margin-bottom:0;">
                    <label>اسم الشبكة على الكرت</label>
                    <input type="text" id="brand-name" value="شبكة صبر ماكس" oninput="renderPrintPreview()" />
                  </div>
                  <div class="field" style="margin-bottom:0;">
                    <label>رقم الدعم الفني</label>
                    <input type="text" id="brand-phone" value="770034372" oninput="renderPrintPreview()" />
                  </div>
                </div>
                <div class="form-grid" style="gap:8px; margin-top:6px;">
                  <div class="field" style="margin-bottom:0;">
                    <label>عدد الكروت في صفحة A4</label>
                    <select id="brand-perpage" onchange="onClassicPerPageChange()">
                      <option value="40">40 كرت (4 × 10)</option>
                      <option value="30">30 كرت (3 × 10)</option>
                      <option value="24">24 كرت (3 × 8)</option>
                    </select>
                  </div>
                  <div class="field" style="margin-bottom:0; display:flex; align-items:flex-end;">
                    <label style="display:flex; align-items:center; gap:6px; margin:0; padding:8px 0; cursor:pointer;">
                      <input type="checkbox" id="brand-qr" checked onchange="renderPrintPreview()" style="width:16px; height:16px;" />
                      <span>إظهار رمز QR</span>
                    </label>
                  </div>
                </div>
              </div>
            </div>

            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-emerald" style="flex:1;" onclick="printCurrentBatch(false)">
                🖨️ طباعة الدفعة الآن (A4)
              </button>
              <button type="button" class="btn btn-light" onclick="printCurrentBatch(true)" title="يطبع كرتاً واحداً فقط للتأكد من تطابق المقاسات قبل طباعة الدفعة">
                🧪 معايرة (كرت واحد)
              </button>
            </div>
          </div>
        </div>

        <div class="card no-print">
          <div class="card-title">📋 سجل الدفعات المولّدة</div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>كود الدفعة</th>
                  <th>الباقة</th>
                  <th>الكمية</th>
                  <th>الموزع</th>
                  <th>التكلفة الإجمالية</th>
                  <th>تاريخ التوليد</th>
                  <th>إجراء</th>
                </tr>
              </thead>
              <tbody id="batches-tbody"></tbody>
            </table>
          </div>
        </div>

        <div id="print-preview-container"></div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 5: PROFILES & BANDWIDTH                                       -->
      <!-- ================================================================= -->
      <section id="tab-profiles" style="display:none;">
        <div class="grid-3">
          <div class="card" id="prof-form-card">
            <div class="card-title" id="prof-form-title">➕ إضافة باقة جديدة (تزامن مع radgroupreply)</div>
            <form onsubmit="handleCreateProfile(event)">
              <input type="hidden" id="prof-edit-id" value="" />
              <div class="field">
                <label>الاسم البرمجي في FreeRADIUS (groupname)</label>
                <input type="text" id="prof-name" dir="ltr" placeholder="1500R" required />
              </div>
              <div class="field">
                <label>اسم الباقة بالعربية (للكروت)</label>
                <input type="text" id="prof-display" placeholder="باقة 6 ميجا - شهرية" required />
              </div>
              <div class="grid-2-form">
                <div class="field">
                  <label>سعر البيع</label>
                  <input type="number" step="0.5" id="prof-price" value="1500" required />
                </div>
                <div class="field">
                  <label>التكلفة على الموزع</label>
                  <input type="number" step="0.5" id="prof-cost" value="1200" required />
                </div>
              </div>
              <div class="field">
                <label>سرعة الميكروتك (Mikrotik-Rate-Limit) — اختياري</label>
                <input type="text" id="prof-speed" dir="ltr" value="" placeholder="مثال: 6M/6M" />
                <div style="font-size:11px; color:#64748b; margin-top:4px;">اختياري — اتركه فارغاً للتحكم بالسرعة من Queues في المايكروتك</div>
              </div>
              <div class="grid-2-form">
                <div class="field">
                  <label>وقت الاستخدام الفعلي (ساعات)</label>
                  <input type="number" id="prof-hours" value="72" min="0" step="any" />
                  <div style="font-size:11px; color:#64748b; margin-top:4px;">يقبل 0 لوقت استخدام مفتوح ومعتمد على الصلاحية والبيانات فقط</div>
                </div>
                <div class="field">
                  <label>الكوتا الإجمالية بالميجابايت (MB)</label>
                  <input type="number" id="prof-quota" value="10240" min="0" />
                  <div style="font-size:11px; color:#64748b; margin-top:4px;">مثال: 10240 لـ 10GB أو 20480 لـ 20GB (ضع 0 لغير محدود)</div>
                </div>
              </div>
              <div class="grid-2-form">
                <div class="field">
                  <label>صلاحية الكارت من أول استخدام (أيام)</label>
                  <input type="number" id="prof-validity" value="30" min="0" />
                  <div style="font-size:11px; color:#64748b; margin-top:4px;">الافتراضي 30 يوماً — يقبل 0 لبدون انتهاء صلاحية</div>
                </div>
                <div class="field">
                  <label>عدد المستخدمين / الأجهزة الافتراضي للباقة</label>
                  <input type="number" id="prof-sim-use" value="1" min="1" max="200" />
                  <div style="font-size:11px; color:#64748b; margin-top:4px;">مثال: 1 لكرت شخصي، أو 4 للباقة العائلية</div>
                </div>
              </div>
              <button type="submit" id="prof-submit-btn" class="btn btn-primary btn-block">💾 حفظ الباقة ومزامنة FreeRADIUS</button>
              <button type="button" id="prof-cancel-btn" class="btn btn-light btn-block" style="display:none; margin-top:8px;" onclick="cancelEditProfile()">✖️ إلغاء التعديل</button>
            </form>
          </div>

          <div id="profiles-list"></div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 6: RESELLERS & RBAC                                           -->
      <!-- ================================================================= -->
      <section id="tab-resellers" style="display:none;">
        <div class="grid-3">
          <div class="card">
            <div class="card-title">👥 إضافة موزع / نقطة بيع جديدة</div>
            <form onsubmit="handleCreateReseller(event)">
              <div class="field">
                <label>اسم الموزع / المتجر</label>
                <input type="text" id="res-name" placeholder="مثال: كافيه الأندلس" required />
              </div>
              <div class="field">
                <label>اسم المستخدم للدخول</label>
                <input type="text" id="res-user" dir="ltr" placeholder="andalus_pos" required />
              </div>
              <div class="field">
                <label>رقم الجوال</label>
                <input type="text" id="res-phone" placeholder="0500000000" />
              </div>
              <div class="grid-2-form">
                <div class="field">
                  <label>الرصيد الافتتاحي</label>
                  <input type="number" id="res-balance" value="500" />
                </div>
                <div class="field">
                  <label>الحد الائتماني</label>
                  <input type="number" id="res-credit" value="200" />
                </div>
              </div>
              <button type="submit" class="btn btn-primary btn-block">➕ إنشاء حساب الموزع</button>
            </form>
          </div>

          <div>
            <div class="card">
              <div class="card-title">💳 قائمة الموزعين وشحن الأرصدة</div>
              <div id="resellers-list" style="display:flex; flex-direction:column; gap:12px;"></div>
            </div>

            <div class="card">
              <div class="card-title">📜 السجل المالي للعمليات والدفعات الشهرية (reseller_transactions)</div>
              <div id="transactions-list" style="display:flex; flex-direction:column; gap:8px;"></div>
            </div>
          </div>
        </div>
      </section>

      <!-- ================================================================= -->
      <!-- TAB 7: FREERADIUS INSPECTOR & MIKROTIK LINKING                    -->
      <!-- ================================================================= -->
      <section id="tab-radius_db" style="display:none;">
        <!-- Quick MikroTik RouterOS Link Script Generator -->
        <div class="card" style="border-color:#c7d2fe; background:#f8fafc;">
          <div class="card-title">
            <span>🔗 أوامر ربط راوتر MikroTik بالسيرفر مباشرة (انسخ والصق في WinBox Terminal)</span>
            <button class="btn btn-primary btn-xs" onclick="copyMikrotikScript()">📋 نسخ الأوامر</button>
          </div>
          <p style="font-size:12px; color:#475569; margin-bottom:10px;">
            تم توليد هذه الأوامر تلقائياً بعنوان IP السيرفر الحالي (<b class="mono" id="vps-host-display">...</b>). تأكد من إضافة IP الراوتر في جدول <b>nas</b> بالأسفل بنفس الـ <b>Secret</b>، وفتح المنافذ <code>1812/udp, 1813/udp, 3799/udp</code> في جدار الحماية.
          </p>
          <pre id="mikrotik-script-box" dir="ltr" style="background:#0f172a; color:#38bdf8; padding:14px; border-radius:10px; font-size:12px; overflow-x:auto; line-height:1.6;"></pre>
        </div>

        <div class="grid-2">
          <!-- Add & List NAS Routers -->
          <div class="card">
            <div class="card-title">🛡️ راوترات MikroTik المعرّفة في جدول nas</div>
            <form onsubmit="handleAddNas(event)" style="margin-bottom:14px; padding-bottom:14px; border-bottom:1px solid var(--border);">
              <div class="form-grid">
                <div class="field">
                  <label>IP الراوتر (أو IP الخط العام للراوتر)</label>
                  <input type="text" id="nas-ip" dir="ltr" placeholder="مثال: 10.10.0.1 أو IP العام" required />
                </div>
                <div class="field">
                  <label>اسم الراوتر (shortname)</label>
                  <input type="text" id="nas-short" dir="ltr" placeholder="MikroTik-Main" required />
                </div>
                <div class="field">
                  <label>كلمة السر (RADIUS Secret)</label>
                  <input type="text" id="nas-secret" dir="ltr" value="RadSecret2026!" required />
                </div>
                <div class="field">
                  <label>الوصف</label>
                  <input type="text" id="nas-desc" placeholder="الراوتر الرئيسي" />
                </div>
              </div>
              <button type="submit" class="btn btn-primary btn-xs">➕ إضافة / تحديث راوتر في جدول nas</button>
            </form>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>IP الراوتر</th>
                    <th>الاسم</th>
                    <th>Secret</th>
                    <th>الوصف</th>
                    <th>حذف</th>
                  </tr>
                </thead>
                <tbody id="nas-tbody"></tbody>
              </table>
            </div>
          </div>

          <!-- Add & List Access Points / Modems Mapping -->
          <div class="card">
            <div class="card-title">📡 ربط المودمات والأكسس بوينت (Access Points IP)</div>
            <form onsubmit="handleAddAp(event)" style="margin-bottom:14px; padding-bottom:14px; border-bottom:1px solid var(--border);">
              <div class="form-grid">
                <div class="field">
                  <label>اسم سيرفر الهوت سبوت (Called-Station-Id)</label>
                  <input type="text" id="ap-match" dir="ltr" placeholder="hotspot1 أو hs-north" required />
                </div>
                <div class="field">
                  <label>IP المودم / الأكسس بوينت الحقيقي</label>
                  <input type="text" id="ap-ip" dir="ltr" placeholder="192.168.10.11" required />
                </div>
                <div class="field">
                  <label>اسم الموقع / المودم</label>
                  <input type="text" id="ap-name" placeholder="مودم البرج الشمالي" required />
                </div>
              </div>
              <button type="submit" class="btn btn-emerald btn-xs">➕ ربط مودم / أكسس بوينت</button>
            </form>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Called-Station-Id</th>
                    <th>IP المودم</th>
                    <th>اسم المودم</th>
                    <th>حذف</th>
                  </tr>
                </thead>
                <tbody id="ap-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-title">🔑 أحدث السجلات في جدول radcheck</div>
            <div class="table-wrap">
              <table dir="ltr" style="text-align:left;">
                <thead>
                  <tr><th>username</th><th>attribute</th><th>op</th><th>value</th></tr>
                </thead>
                <tbody id="radcheck-tbody"></tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-title">🔗 أحدث السجلات في جدول radusergroup</div>
            <div class="table-wrap">
              <table dir="ltr" style="text-align:left;">
                <thead>
                  <tr><th>username</th><th>groupname</th><th>priority</th></tr>
                </thead>
                <tbody id="radusergroup-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <!-- ===================================================================== -->
  <!-- USER / CARD DETAILS MODAL (Matching MikroTik User Manager Screenshot) -->
  <!-- ===================================================================== -->
  <div class="modal-backdrop" id="user-details-modal" onclick="if(event.target===this) closeUserModal()">
    <div class="um-modal">
      <div class="um-header">
        <span id="um-modal-title">تفاصيل المستخدم</span>
        <button class="um-close" onclick="closeUserModal()">✕</button>
      </div>

      <div class="um-body" id="um-modal-body"></div>

      <div class="um-footer">
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn btn-primary" onclick="saveUserDetails()">💾 حفظ التعديلات</button>
          <button class="btn btn-indigo" style="background:#312e81; color:#fff;" onclick="toggleUserSessionsTable()">
            📊 عرض الجلسات الخاصة بالكرت (<span id="um-sessions-count">0</span>)
          </button>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;" id="um-footer-actions"></div>
      </div>
    </div>
  </div>

  <!-- ===================================================================== -->
  <!-- SMART BULK CONFIRMATION MODAL                                         -->
  <!-- ===================================================================== -->
  <div class="modal-backdrop" id="bulk-confirm-modal" onclick="if(event.target===this) closeBulkConfirmModal()">
    <div class="confirm-card">
      <div class="confirm-head">
        <span id="bulk-confirm-title">تأكيد الإجراء الجماعي</span>
        <button class="btn btn-light btn-xs" onclick="closeBulkConfirmModal()">✕</button>
      </div>
      <div class="confirm-body" id="bulk-confirm-body"></div>
      <div class="confirm-foot">
        <button class="btn btn-light" onclick="closeBulkConfirmModal()">إلغاء</button>
        <button class="btn btn-danger" id="bulk-confirm-submit-btn" onclick="executePendingBulkAction()">تنفيذ الإجراء</button>
      </div>
    </div>
  </div>

  <!-- ===================================================================== -->
  <!-- QUICK EXPIRED CLEANUP MODAL                                           -->
  <!-- ===================================================================== -->
  <div class="modal-backdrop" id="expired-cleanup-modal" onclick="if(event.target===this) closeExpiredCleanupModal()">
    <div class="confirm-card">
      <div class="confirm-head">
        <span>🧹 تنظيف الكروت المنتهية</span>
        <button class="btn btn-light btn-xs" onclick="closeExpiredCleanupModal()">✕</button>
      </div>
      <div class="confirm-body">
        <p style="margin-bottom:10px;">اختر نطاق الكروت المنتهية المراد حذفها نهائياً من النظام وجداول FreeRADIUS:</p>
        <div class="field">
          <label>نطاق التنظيف</label>
          <select id="expired-cleanup-days" onchange="updateExpiredCleanupPreview()">
            <option value="0">جميع الكروت المنتهية (ضمن الفلاتر الحالية)</option>
            <option value="7">الكروت المنتهية منذ أكثر من 7 أيام</option>
            <option value="30">الكروت المنتهية منذ أكثر من 30 يوماً</option>
          </select>
        </div>
        <div id="expired-cleanup-preview" class="warn-box" style="background:#f8fafc; border-color:#cbd5e1; color:#1e293b;">
          جاري حساب عدد الكروت المطابقة...
        </div>
        <label class="check-row" style="margin-top:12px;">
          <input type="checkbox" id="expired-cleanup-confirm-check" class="cards-checkbox" />
          <span>أؤكد أنني أرغب بالحذف النهائي ولا يمكن التراجع عن ذلك</span>
        </label>
      </div>
      <div class="confirm-foot">
        <button class="btn btn-light" onclick="closeExpiredCleanupModal()">إلغاء</button>
        <button class="btn btn-danger" id="expired-cleanup-submit-btn" onclick="executeExpiredCleanup()">🗑️ حذف الكروت المنتهية</button>
      </div>
    </div>
  </div>

  <!-- ===================================================================== -->
  <!-- VISUAL VOUCHER TEMPLATE STUDIO MODAL                                  -->
  <!-- ===================================================================== -->
  <div class="modal-backdrop" id="template-studio-modal" onclick="if(event.target===this) closeTemplateStudio()">
    <div class="studio-modal">
      <div class="studio-header">
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <strong id="studio-modal-title" style="font-size:15px;">🎨 استوديو تصميم قالب الكرت</strong>
          <span id="studio-clone-hint" class="tag tag-amber" style="display:none;">نسخة جديدة — ارفع صورة الفئة واربط الباقة</span>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <input type="file" id="studio-image-file-input" accept="image/png,image/jpeg,image/webp" style="display:none;" onchange="handleStudioImageSelected(event)" />
          <button type="button" class="btn btn-primary btn-xs" onclick="document.getElementById('studio-image-file-input').click()">
            🖼️ رفع / تبديل صورة القالب
          </button>
          <button type="button" class="um-close" onclick="closeTemplateStudio()">✕</button>
        </div>
      </div>

      <div class="studio-body">
        <!-- Interactive Canvas Pane -->
        <div class="studio-canvas-pane">
          <div class="studio-toolbar">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <label style="font-weight:700;">التكبير:</label>
              <input type="range" id="studio-zoom-range" min="60" max="160" value="100" oninput="onStudioZoomChange(this.value)" />
              <span id="studio-zoom-label" class="mono">100%</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span id="studio-card-mm-readout" class="mono" style="color:#4338ca; font-weight:700;"></span>
              <button type="button" class="btn btn-light btn-xs" id="studio-grid-toggle-btn" onclick="toggleStudioMiniSheet()">
                📄 معاينة الورقة A4
              </button>
            </div>
          </div>

          <div class="studio-stage-wrap" id="studio-stage-wrap">
            <div id="studio-stage-container"></div>
          </div>

          <div style="width:100%; font-size:11.5px; color:#475569; text-align:center;">
            💡 اسحب العناصر بالماوس أو حرّكها بالأسهم (<span class="mono">0.2%</span>) أو <span class="mono">Shift + الأسهم</span> (<span class="mono">1%</span>) لضبط التطابق الدقيق فوق خانات التصميم.
          </div>
        </div>

        <!-- Inspector Sidebar -->
        <div class="studio-inspector">
          <div class="studio-tabs">
            <button type="button" class="studio-tab-btn active" id="st-tab-btn-general" onclick="switchStudioTab('general')">1) القالب والباقة</button>
            <button type="button" class="studio-tab-btn" id="st-tab-btn-elements" onclick="switchStudioTab('elements')">2) العناصر والخط</button>
            <button type="button" class="studio-tab-btn" id="st-tab-btn-page" onclick="switchStudioTab('page')">3) الورقة والشبكة</button>
          </div>

          <!-- Tab 1: General & Profile Linking -->
          <div class="studio-tab-pane" id="st-tab-general">
            <div class="field">
              <label>اسم القالب</label>
              <input type="text" id="st-name" placeholder="مثال: صبر ماكس - 300 ريال" oninput="studioDraft.name = this.value" />
            </div>
            <div class="field">
              <label>نوع القالب</label>
              <select id="st-mode" onchange="onStudioModeChange(this.value)">
                <option value="IMAGE_OVERLAY">قالب صورة جاهزة (Image Overlay)</option>
                <option value="CLASSIC_CARD">قالب مرن بدون خلفية (Classic Card)</option>
              </select>
            </div>
            <div class="field">
              <label>ربط تلقائي بالباقة (Auto-Match Profile)</label>
              <select id="st-default-profile" onchange="studioDraft.default_profile_id = this.value ? Number(this.value) : null">
                <option value="">-- بدون ربط تلقائي --</option>
              </select>
              <div style="font-size:11px; color:#64748b; margin-top:3px;">عند اختيار هذه الباقة في صفحة التوليد سيتم تفعيل هذا القالب تلقائياً.</div>
            </div>
            <div class="field" id="st-is-default-wrap" style="display:flex; align-items:center; gap:8px;">
              <input type="checkbox" id="st-is-default" onchange="studioDraft.is_default = this.checked" style="width:16px; height:16px;" />
              <label for="st-is-default" style="margin:0; cursor:pointer;">تعيين كقالب افتراضي للنظام</label>
            </div>
            <div class="field" style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-xs" onclick="document.getElementById('studio-image-file-input').click()">
                🖼️ اختيار / تغيير الصورة (PNG/JPG/WebP)
              </button>
              <button type="button" class="btn btn-light btn-xs" onclick="clearStudioImage()">
                🧹 إزالة الصورة
              </button>
            </div>
            <div class="form-grid" style="gap:8px; margin-top:8px;">
              <div class="field">
                <label>اسم الشبكة (للعناصر النصية)</label>
                <input type="text" id="st-network-name" oninput="studioDraft.layout.card.networkName = this.value; renderStudioCanvas();" />
              </div>
              <div class="field">
                <label>رقم الدعم (للعناصر النصية)</label>
                <input type="text" id="st-support-phone" oninput="studioDraft.layout.card.supportPhone = this.value; renderStudioCanvas();" />
              </div>
            </div>
          </div>

          <!-- Tab 2: Elements & Typography -->
          <div class="studio-tab-pane" id="st-tab-elements" style="display:none;">
            <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:6px;">تفعيل / تحديد العناصر على الكرت:</div>
            <div id="studio-elements-list" style="margin-bottom:10px;"></div>
            <div id="studio-selected-props" style="border-top:1px solid #e2e8f0; padding-top:10px;"></div>
          </div>

          <!-- Tab 3: Page & Grid -->
          <div class="studio-tab-pane" id="st-tab-page" style="display:none;">
            <div class="field">
              <label>تجهيزات سريعة للشبكة (Presets)</label>
              <div style="display:flex; gap:4px; flex-wrap:wrap;">
                <button type="button" class="btn btn-light btn-xs" onclick="applyStudioGridPreset(3,8,'portrait')">3×8 طولي (24)</button>
                <button type="button" class="btn btn-light btn-xs" onclick="applyStudioGridPreset(3,9,'portrait')">3×9 طولي (27)</button>
                <button type="button" class="btn btn-light btn-xs" onclick="applyStudioGridPreset(4,7,'landscape')">4×7 عرضي (28)</button>
                <button type="button" class="btn btn-light btn-xs" onclick="applyStudioGridPreset(4,8,'portrait')">4×8 طولي (32)</button>
                <button type="button" class="btn btn-light btn-xs" onclick="applyStudioGridPreset(4,10,'portrait')">4×10 طولي (40)</button>
              </div>
            </div>

            <div class="form-grid" style="gap:8px;">
              <div class="field">
                <label>اتجاه صفحة A4</label>
                <select id="st-orientation" onchange="studioDraft.layout.page.orientation = this.value; renderStudioCanvas(); updateStudioMetricsUI();">
                  <option value="portrait">طولي (Portrait 210×297mm)</option>
                  <option value="landscape">عرضي (Landscape 297×210mm)</option>
                </select>
              </div>
              <div class="field">
                <label>تناسب أبعاد البطاقة</label>
                <select id="st-fit-mode" onchange="studioDraft.layout.page.fitMode = this.value; renderStudioCanvas(); updateStudioMetricsUI();">
                  <option value="ASPECT_LOCKED">الحفاظ على نسبة الصورة (موصى به)</option>
                  <option value="FILL_GRID">ملء كامل الخلية (Fill Grid)</option>
                </select>
              </div>
              <div class="field">
                <label>عدد الأعمدة (Cols)</label>
                <input type="number" id="st-cols" min="1" max="8" onchange="studioDraft.layout.page.cols = Math.max(1, Math.min(8, Number(this.value)||3)); renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>عدد الصفوف (Rows)</label>
                <input type="number" id="st-rows" min="1" max="15" onchange="studioDraft.layout.page.rows = Math.max(1, Math.min(15, Number(this.value)||8)); renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>هامش علوي/سفلي (mm)</label>
                <input type="number" id="st-margin-y" min="0" max="25" step="0.5" onchange="const v=Number(this.value)||0; studioDraft.layout.page.marginTopMm=v; studioDraft.layout.page.marginBottomMm=v; renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>هامش يمين/يسار (mm)</label>
                <input type="number" id="st-margin-x" min="0" max="25" step="0.5" onchange="const v=Number(this.value)||0; studioDraft.layout.page.marginLeftMm=v; studioDraft.layout.page.marginRightMm=v; renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>الفجوة الأفقية (mm)</label>
                <input type="number" id="st-gap-x" min="0" max="15" step="0.5" onchange="studioDraft.layout.page.gapXMm = Math.max(0, Number(this.value)||0); renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>الفجوة العمودية (mm)</label>
                <input type="number" id="st-gap-y" min="0" max="15" step="0.5" onchange="studioDraft.layout.page.gapYMm = Math.max(0, Number(this.value)||0); renderStudioCanvas(); updateStudioMetricsUI();" />
              </div>
              <div class="field">
                <label>نمط حدود الكرت</label>
                <select id="st-border-style" onchange="studioDraft.layout.card.borderStyle = this.value; renderStudioCanvas();">
                  <option value="none">بدون إطار (للقوالب الجاهزة)</option>
                  <option value="dashed">إطار متقطع للقص (Dashed)</option>
                  <option value="solid">إطار متصل (Solid)</option>
                </select>
              </div>
              <div class="field" style="display:flex; align-items:flex-end;">
                <label style="display:flex; align-items:center; gap:6px; margin:0; padding:8px 0; cursor:pointer;">
                  <input type="checkbox" id="st-cut-marks" onchange="studioDraft.layout.page.showCutMarks = this.checked; renderStudioCanvas();" style="width:16px; height:16px;" />
                  <span>علامات القص بالزوايا (+)</span>
                </label>
              </div>
            </div>
            <div id="st-page-summary" class="warn-box" style="background:#eef2ff; border-color:#c7d2fe; color:#312e81; margin-top:6px;"></div>
          </div>
        </div>
      </div>

      <div id="studio-error-banner" style="display:none; background:#fef2f2; color:#991b1b; border-top:1px solid #fecaca; padding:9px 16px; font-size:12.5px; font-weight:700;"></div>

      <div class="studio-footer">
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="studio-save-btn" class="btn btn-primary" onclick="saveStudioTemplate(false)">💾 حفظ القالب</button>
          <button type="button" id="studio-save-as-new-btn" class="btn btn-amber" onclick="saveStudioTemplate(true)">📋 حفظ كقالب جديد (نسخة)</button>
        </div>
        <button type="button" class="btn btn-light" onclick="closeTemplateStudio()">إغلاق</button>
      </div>
    </div>
  </div>

  <script>
    let currentTab = 'dashboard';
    let currentActorId = 1;
    let currentCardsStatusFilter = 'ALL';
    let currentExpiredReasonFilter = 'ALL';
    let currentExpiredReasonCounts = { ALL: 0, TIME: 0, VALIDITY: 0, DATA: 0, OTHER: 0 };
    let currentPrintableBatch = null;
    let currentProfiles = [];
    let currentTemplates = [];
    let activeTemplateId = null;
    let studioDraft = null;
    let studioSelectedElId = 'el_pin';
    let studioZoom = 100;
    let studioMiniSheet = false;
    let studioPendingImageDataUrl = null;
    let studioActiveTab = 'general';
    let studioIsClonePrompt = false;
    const qrSvgCache = new Map();
    const DEFAULT_QR_URL_TEMPLATE = 'http://10.0.0.1/login.html?username={{username}}&password={{password}}';
    let activeModalUsername = null;
    let showModalSessions = false;

    const ALLOWED_CARD_LIMITS = [20, 50, 100, 250, 500, 1000];
    let savedCardLimit = 50;
    try {
      const rawLim = Number(localStorage.getItem('radiuspro_cards_limit'));
      if (ALLOWED_CARD_LIMITS.includes(rawLim)) savedCardLimit = rawLim;
    } catch {}
    let cardsPage = 1;
    let cardsLimit = savedCardLimit;
    let currentPageCards = [];
    let currentCardsPagination = { page: 1, limit: savedCardLimit, total: 0, totalPages: 1 };
    let currentCardsStatusCounts = { ALL: 0, UNUSED: 0, ACTIVE: 0, EXPIRED: 0, DISABLED: 0 };
    let selectedCardUsernames = new Set();
    let selectAllFiltered = false;
    let lastCheckedCardIndex = null;
    let cardsSearchTimer = null;
    let cardsFetchController = null;
    let pendingBulkContext = null;
    let currentActorRole = 'SUPER_ADMIN';

    function formatBytes(bytes) {
      const b = Number(bytes) || 0;
      if (b <= 0) return '0 B';
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
      const i = Math.floor(Math.log(b) / Math.log(1024));
      return (b / Math.pow(1024, i)).toFixed(1) + ' ' + units[i];
    }

    function formatMib(bytes) {
      const b = Number(bytes) || 0;
      return (b / (1024 * 1024)).toFixed(1) + ' MiB';
    }

    function formatUptime(sec) {
      const s = Math.max(0, Number(sec) || 0);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      if (h > 0) return h + 'h' + m + 'm' + r + 's';
      if (m > 0) return m + 'm' + r + 's';
      return r + 's';
    }

    function formatQuotaMb(mb) {
      const val = Number(mb);
      if (!val || val <= 0) return 'غير محدود';
      if (val >= 1024) {
        const gb = val / 1024;
        const gbStr = Number.isInteger(gb) ? String(gb) : gb.toFixed(1);
        return gbStr + ' GB (' + val + ' MB)';
      }
      return val + ' MB';
    }

    function formatHoursFromSeconds(sec) {
      const val = Number(sec);
      if (!val || val <= 0) return 'مفتوح (غير محدود)';
      const hrs = val / 3600;
      return (Number.isInteger(hrs) ? String(hrs) : hrs.toFixed(1)) + ' ساعة';
    }

    function formatValidityDays(days) {
      const val = Number(days);
      if (!val || val <= 0) return 'بدون انتهاء صلاحية';
      return val + ' يوم';
    }

    function formatSpeedLabel(speed) {
      const s = String(speed || '').trim();
      return s || 'من المايكروتك (Queues)';
    }

    function formatDateTime(val) {
      if (!val) return '-';
      const d = new Date(val);
      if (Number.isNaN(d.getTime())) return String(val);
      return d.toLocaleString('en-US');
    }

    function showToast(type, msg) {
      const box = document.getElementById('toast-box');
      box.style.display = 'block';
      box.style.background = type === 'success' ? '#ecfdf5' : '#fef2f2';
      box.style.color = type === 'success' ? '#065f46' : '#991b1b';
      box.style.border = type === 'success' ? '1px solid #a7f3d0' : '1px solid #fecaca';
      box.textContent = (type === 'success' ? '✅ ' : '⚠️ ') + msg;
      setTimeout(() => { box.style.display = 'none'; }, 5000);
    }

    function closeOpenResetMenus() {
      document.querySelectorAll('.reset-menu.open').forEach((el) => el.classList.remove('open'));
    }

    function openSidebar() {
      const sb = document.getElementById('sidebar');
      const bd = document.getElementById('sidebar-backdrop');
      const btn = document.getElementById('menu-toggle-btn');
      if (sb) sb.classList.add('open');
      if (bd) bd.classList.add('open');
      if (btn) btn.setAttribute('aria-expanded', 'true');
      document.body.classList.add('no-scroll');
    }

    function closeSidebar() {
      const sb = document.getElementById('sidebar');
      const bd = document.getElementById('sidebar-backdrop');
      const btn = document.getElementById('menu-toggle-btn');
      if (sb) sb.classList.remove('open');
      if (bd) bd.classList.remove('open');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('no-scroll');
    }

    function toggleSidebar() {
      const sb = document.getElementById('sidebar');
      if (sb && sb.classList.contains('open')) closeSidebar();
      else openSidebar();
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSidebar();
        closeOpenResetMenus();
        const tplModal = document.getElementById('template-studio-modal');
        if (tplModal && tplModal.classList.contains('open')) { closeTemplateStudio(); return; }
        const modal = document.getElementById('user-details-modal');
        if (modal && modal.classList.contains('open')) closeUserModal();
        const bulkModal = document.getElementById('bulk-confirm-modal');
        if (bulkModal && bulkModal.classList.contains('open')) closeBulkConfirmModal();
        const cleanModal = document.getElementById('expired-cleanup-modal');
        if (cleanModal && cleanModal.classList.contains('open')) closeExpiredCleanupModal();
      }
      const tplModal = document.getElementById('template-studio-modal');
      if (tplModal && tplModal.classList.contains('open') && studioDraft && studioSelectedElId) {
        const tag = (document.activeElement && document.activeElement.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const step = e.shiftKey ? 1 : 0.2;
        let dx = 0;
        let dy = 0;
        if (e.key === 'ArrowLeft') dx = -step;
        else if (e.key === 'ArrowRight') dx = step;
        else if (e.key === 'ArrowUp') dy = -step;
        else if (e.key === 'ArrowDown') dy = step;
        if (dx !== 0 || dy !== 0) {
          e.preventDefault();
          const el = (studioDraft.layout.elements || []).find((item) => item.id === studioSelectedElId);
          if (el) {
            el.xPct = clampNum(Number(el.xPct) + dx, 0, Math.max(0, 100 - Number(el.wPct)));
            el.yPct = clampNum(Number(el.yPct) + dy, 0, Math.max(0, 100 - Number(el.hPct)));
            renderStudioCanvas();
            syncSelectedElementNumericInputs();
          }
        }
      }
    });

    window.addEventListener('scroll', closeOpenResetMenus, true);
    window.addEventListener('resize', () => {
      closeOpenResetMenus();
      if (window.innerWidth > 1024) closeSidebar();
    });

    // Close open reset menus when clicking outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.reset-wrap')) {
        closeOpenResetMenus();
      }
    });

    function toggleResetMenu(menuId, ev) {
      ev.stopPropagation();
      const menu = document.getElementById(menuId);
      if (!menu) return;
      const wasOpen = menu.classList.contains('open');
      closeOpenResetMenus();
      if (wasOpen) return;

      const trigger = ev.currentTarget || ev.target;
      const rect = trigger.getBoundingClientRect();
      menu.classList.add('open');
      const menuRect = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuRect.width - 8));
      let top = rect.bottom + 4;
      if (top + menuRect.height > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menuRect.height - 4);
      }
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
    }

    async function api(path, options = {}) {
      const res = await fetch(path, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          'x-actor-id': String(currentActorId),
          ...(options.headers || {})
        }
      });
      const rawText = await res.text();
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = { message: rawText ? rawText.slice(0, 200) : ('خطأ من الخادم (HTTP ' + res.status + ')') };
      }
      if (!res.ok) throw new Error(data.message || ('خطأ في العملية (HTTP ' + res.status + ')'));
      return data;
    }

    const TAB_TITLES = {
      dashboard: 'لوحة القيادة ومؤشرات الأداء اللحظية',
      reports: 'التقارير والمبيعات واستهلاك الرصيد',
      cards: 'إدارة الكروت والمستخدمين',
      sessions: 'المتصلون الآن ومراقبة الجلسات (Live CoA)',
      vouchers: 'توليد وطباعة الكروت (A4)',
      profiles: 'الباقات والسرعات (Profiles)',
      resellers: 'الموزعون والأرصدة والعمليات المالية (RBAC)',
      radius_db: 'فاحص جداول FreeRADIUS وربط MikroTik'
    };

    let currentReportPreset = 'today';
    let currentReportMode = 'activated';
    let lastReportData = null;

    function openReportsWithPreset(preset) {
      currentReportPreset = preset || 'today';
      updateReportFilterPillsUI();
      switchTab('reports');
    }

    function switchTab(tab, statusFilter = null) {
      currentTab = tab;
      closeSidebar();
      closeOpenResetMenus();
      const titleEl = document.getElementById('page-title');
      if (titleEl && TAB_TITLES[tab]) titleEl.textContent = TAB_TITLES[tab];
      ['dashboard', 'reports', 'cards', 'sessions', 'vouchers', 'profiles', 'resellers', 'radius_db'].forEach((t) => {
        const sec = document.getElementById('tab-' + t);
        if (sec) sec.style.display = t === tab ? 'block' : 'none';
        const btn = document.getElementById('nav-' + t);
        if (btn) btn.className = 'nav-btn' + (t === tab ? ' active' : '');
      });
      if (tab === 'reports') {
        loadReports();
      }
      if (tab === 'cards') {
        if (statusFilter) {
          currentCardsStatusFilter = statusFilter;
          if (statusFilter !== 'EXPIRED') currentExpiredReasonFilter = 'ALL';
          cardsPage = 1;
          clearCardsSelection(false);
          updateStatusPillsUI();
        }
        loadCardsDirectory();
      }
      if (tab === 'sessions') {
        loadSessions();
      }
    }

    function updateExpiredReasonPillsUI() {
      document.querySelectorAll('#cards-expired-reason-pills .pill-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-exp-reason') === currentExpiredReasonFilter);
      });
    }

    function updateExpiredReasonCountsUI(counts) {
      if (!counts) return;
      currentExpiredReasonCounts = counts;
      ['ALL', 'TIME', 'VALIDITY', 'DATA', 'OTHER'].forEach((r) => {
        const el = document.getElementById('exp-cnt-' + r);
        if (el) el.textContent = Number(counts[r] || 0).toLocaleString('en-US');
      });
      const otherPill = document.getElementById('exp-pill-OTHER');
      if (otherPill) {
        otherPill.style.display = (Number(counts.OTHER || 0) > 0 || currentExpiredReasonFilter === 'OTHER') ? 'inline-flex' : 'none';
      }
      updateExpiredReasonPillsUI();
    }

    function updateStatusPillsUI() {
      document.querySelectorAll('#cards-status-pills .pill-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-status') === currentCardsStatusFilter);
      });
      const expSub = document.getElementById('cards-expired-subfilters');
      if (expSub) {
        expSub.style.display = currentCardsStatusFilter === 'EXPIRED' ? 'flex' : 'none';
      }
      updateExpiredReasonPillsUI();
      const cleanupBtn = document.getElementById('expired-cleanup-btn');
      if (cleanupBtn) {
        const expCount = Number(currentCardsStatusCounts.EXPIRED || 0);
        cleanupBtn.style.display = (currentCardsStatusFilter === 'EXPIRED' && expCount > 0) ? 'inline-flex' : 'none';
      }
    }

    function filterCardsByStatus(status) {
      currentCardsStatusFilter = status;
      if (status !== 'EXPIRED') {
        currentExpiredReasonFilter = 'ALL';
      }
      cardsPage = 1;
      clearCardsSelection(false);
      updateStatusPillsUI();
      loadCardsDirectory();
    }

    function filterExpiredByReason(reason) {
      currentExpiredReasonFilter = reason || 'ALL';
      cardsPage = 1;
      clearCardsSelection(false);
      updateExpiredReasonPillsUI();
      loadCardsDirectory();
    }

    function onCardsFilterChange() {
      cardsPage = 1;
      clearCardsSelection(false);
      loadCardsDirectory();
    }

    function onCardsSearchInput() {
      if (cardsSearchTimer) clearTimeout(cardsSearchTimer);
      cardsSearchTimer = setTimeout(() => {
        cardsPage = 1;
        clearCardsSelection(false);
        loadCardsDirectory();
      }, 300);
    }

    function onCardsLimitChange(val) {
      const n = Number(val);
      cardsLimit = ALLOWED_CARD_LIMITS.includes(n) ? n : 50;
      try { localStorage.setItem('radiuspro_cards_limit', String(cardsLimit)); } catch {}
      cardsPage = 1;
      clearCardsSelection(false);
      loadCardsDirectory();
    }

    function changeActor(val) {
      currentActorId = Number(val);
      cardsPage = 1;
      clearCardsSelection(false);
      refreshAll();
    }

    /**
     * Renders the 5 operational action buttons for any card row (in Active Sessions or Cards Directory)
     */
    function renderFiveActionsHtml(username, isOnline, status, prefixId) {
      const menuId = 'reset-menu-' + prefixId + '-' + username;
      return \`
        <div class="action-group">
          <button class="btn btn-danger btn-xs" onclick="cardAction('\${username}', 'disconnect')" title="فصل أو إغلاق الجلسة الحية">
            ⛔ فصل
          </button>
          \${status === 'DISABLED'
            ? \`<button class="btn btn-emerald btn-xs" onclick="cardAction('\${username}', 'enable')">✅ تمكين</button>\`
            : \`<button class="btn btn-amber btn-xs" onclick="cardAction('\${username}', 'disable')">🚫 تعطيل</button>\`
          }
          \${status !== 'DISABLED'
            ? \`<button class="btn btn-light btn-xs" onclick="cardAction('\${username}', 'enable')" title="تمكين الكرت">✅ تمكين</button>\`
            : ''
          }
          <div class="reset-wrap">
            <button class="btn btn-light btn-xs" onclick="toggleResetMenu('\${menuId}', event)">
              🔄 تصفير ▾
            </button>
            <div class="reset-menu" id="\${menuId}">
              <button class="reset-item" onclick="cardAction('\${username}', 'reset', 'DATA_TIME')">📊 تصفير الاستهلاك والوقت فقط</button>
              <button class="reset-item" onclick="cardAction('\${username}', 'reset', 'MAC_ONLY')">🔓 فك قفل الماك أدريس فقط</button>
              <button class="reset-item" style="color:#dc2626;" onclick="cardAction('\${username}', 'reset', 'FULL_RESET')">♻️ تصفير شامل وإعادة الكرت كجديد</button>
            </div>
          </div>
          <button class="btn btn-danger btn-xs" onclick="confirmDeleteCard('\${username}')" title="حذف الكرت نهائياً">
            🗑️ حذف
          </button>
        </div>
      \`;
    }

    async function cardAction(username, action, resetMode = 'FULL_RESET') {
      document.querySelectorAll('.reset-menu.open').forEach((el) => el.classList.remove('open'));
      try {
        const res = await api('/api/vouchers/cards/' + encodeURIComponent(username) + '/action', {
          method: 'POST',
          body: JSON.stringify({ action, resetMode })
        });
        showToast('success', res.message);
        await refreshAll();
        if (activeModalUsername === username) {
          if (action === 'delete') closeUserModal();
          else openUserModal(username);
        }
      } catch (e) {
        showToast('error', e.message);
      }
    }

    function confirmDeleteCard(username) {
      if (confirm('هل أنت متأكد من حذف الكرت (' + username + ') نهائياً من النظام وجداول FreeRADIUS؟')) {
        cardAction(username, 'delete');
      }
    }

    function getCurrentCardsFilters(extra = {}) {
      return {
        status: currentCardsStatusFilter,
        expiredReason: currentCardsStatusFilter === 'EXPIRED' ? currentExpiredReasonFilter : 'ALL',
        profileId: document.getElementById('cards-profile-filter')?.value || 'ALL',
        batchId: document.getElementById('cards-batch-filter')?.value || 'ALL',
        resellerId: currentActorRole === 'SUPER_ADMIN'
          ? (document.getElementById('cards-reseller-filter')?.value || 'ALL')
          : 'ALL',
        search: (document.getElementById('cards-search')?.value || '').trim(),
        sort: document.getElementById('cards-sort-filter')?.value || 'newest',
        ...extra
      };
    }

    function updateCardsStatusCountsUI(counts) {
      if (!counts) return;
      currentCardsStatusCounts = counts;
      ['ALL', 'UNUSED', 'ACTIVE', 'EXPIRED', 'DISABLED'].forEach((st) => {
        const el = document.getElementById('pill-cnt-' + st);
        if (el) el.textContent = Number(counts[st] || 0).toLocaleString('en-US');
      });
      updateStatusPillsUI();
    }

    function clearCardsSelection(updateUi = true) {
      selectedCardUsernames.clear();
      selectAllFiltered = false;
      lastCheckedCardIndex = null;
      if (updateUi) updateBulkSelectionUI();
    }

    function handleCardCheckboxClick(ev, idx, username) {
      ev.stopPropagation();
      const checked = Boolean(ev.target.checked);

      if (ev.shiftKey && lastCheckedCardIndex !== null && currentPageCards.length > 0) {
        const start = Math.min(lastCheckedCardIndex, idx);
        const end = Math.max(lastCheckedCardIndex, idx);
        for (let i = start; i <= end; i++) {
          const item = currentPageCards[i];
          if (!item) continue;
          if (checked) selectedCardUsernames.add(item.username);
          else selectedCardUsernames.delete(item.username);
        }
      } else {
        if (checked) selectedCardUsernames.add(username);
        else selectedCardUsernames.delete(username);
      }

      if (!checked) selectAllFiltered = false;
      lastCheckedCardIndex = idx;
      updateBulkSelectionUI();
    }

    function toggleSelectAllPage(checked) {
      selectAllFiltered = false;
      lastCheckedCardIndex = null;
      for (const c of currentPageCards) {
        if (checked) selectedCardUsernames.add(c.username);
        else selectedCardUsernames.delete(c.username);
      }
      updateBulkSelectionUI();
    }

    function enableSelectAllFiltered() {
      selectAllFiltered = true;
      updateBulkSelectionUI();
    }

    function updateBulkSelectionUI() {
      const pageCount = currentPageCards.length;
      let selectedOnPage = 0;
      const checkboxes = document.querySelectorAll('#cards-tbody .card-row-cb');
      checkboxes.forEach((cb) => {
        const uname = cb.getAttribute('data-username');
        const isSel = selectAllFiltered || selectedCardUsernames.has(uname);
        cb.checked = isSel;
        if (isSel) selectedOnPage++;
        const tr = cb.closest('tr');
        if (tr) tr.classList.toggle('row-selected', isSel);
      });

      const master = document.getElementById('cards-select-all');
      if (master) {
        if (pageCount === 0) {
          master.checked = false;
          master.indeterminate = false;
        } else {
          master.checked = selectedOnPage === pageCount;
          master.indeterminate = selectedOnPage > 0 && selectedOnPage < pageCount;
        }
      }

      const bar = document.getElementById('cards-bulk-bar');
      const label = document.getElementById('bulk-selected-label');
      const totalFiltered = Number(currentCardsPagination.total || 0);
      const effectiveCount = selectAllFiltered ? totalFiltered : selectedCardUsernames.size;

      if (bar && label) {
        if (effectiveCount > 0) {
          bar.classList.add('open');
          label.textContent = selectAllFiltered
            ? ('تم تحديد جميع الكروت المطابقة للفلتر: ' + totalFiltered.toLocaleString('en-US') + ' كرت')
            : ('تم تحديد ' + effectiveCount.toLocaleString('en-US') + ' كرت');
        } else {
          bar.classList.remove('open');
        }
      }

      const banner = document.getElementById('select-all-filtered-banner');
      if (banner) {
        const allPageSelected = pageCount > 0 && selectedOnPage === pageCount;
        if (selectAllFiltered && totalFiltered > pageCount) {
          banner.classList.add('open');
          banner.innerHTML =
            '<span>تم تحديد جميع الكروت المطابقة للفلتر (<b>' + totalFiltered.toLocaleString('en-US') + '</b> كرت عبر كل الصفحات).</span>' +
            '<button class="select-all-link" style="background:#475569;" onclick="clearCardsSelection()">إلغاء التحديد الشامل</button>';
        } else if (allPageSelected && totalFiltered > pageCount) {
          banner.classList.add('open');
          banner.innerHTML =
            '<span>تم تحديد <b>' + pageCount.toLocaleString('en-US') + '</b> كرت في هذه الصفحة.</span>' +
            '<button class="select-all-link" onclick="enableSelectAllFiltered()">تحديد جميع الكروت المطابقة للفلتر (' + totalFiltered.toLocaleString('en-US') + ' كرت)</button>';
        } else {
          banner.classList.remove('open');
          banner.innerHTML = '';
        }
      }
    }

    function goToCardsPage(targetPage) {
      const totalPages = Math.max(1, Number(currentCardsPagination.totalPages || 1));
      const next = Math.min(totalPages, Math.max(1, parseInt(targetPage, 10) || 1));
      if (next === cardsPage) return;
      cardsPage = next;
      loadCardsDirectory();
    }

    function jumpToCardsPageInput() {
      const inp = document.getElementById('pg-jump-input');
      if (!inp) return;
      goToCardsPage(inp.value);
    }

    function onPgJumpKeydown(ev) {
      if (ev.key === 'Enter') jumpToCardsPageInput();
    }

    function renderCardsPagination() {
      const bar = document.getElementById('cards-pagination-bar');
      if (!bar) return;
      const p = currentCardsPagination;
      const total = Number(p.total || 0);
      const page = Number(p.page || 1);
      const limit = Number(p.limit || cardsLimit);
      const totalPages = Math.max(1, Number(p.totalPages || 1));

      if (total === 0) {
        bar.innerHTML = '<span>لا توجد نتائج لعرضها</span>';
        return;
      }

      const startIdx = (page - 1) * limit + 1;
      const endIdx = Math.min(total, startIdx + currentPageCards.length - 1);

      const pageNums = [];
      const addPage = (n) => {
        if (n >= 1 && n <= totalPages && !pageNums.includes(n)) pageNums.push(n);
      };
      addPage(1);
      for (let i = page - 2; i <= page + 2; i++) addPage(i);
      addPage(totalPages);
      pageNums.sort((a, b) => a - b);

      let numsHtml = '';
      let prev = 0;
      for (const n of pageNums) {
        if (prev && n - prev > 1) {
          numsHtml += '<span style="padding:0 4px; color:#94a3b8;">...</span>';
        }
        numsHtml += '<button class="pg-btn ' + (n === page ? 'active' : '') + '" onclick="goToCardsPage(' + n + ')">' + n + '</button>';
        prev = n;
      }

      bar.innerHTML =
        '<div>عرض <b class="mono">' + startIdx.toLocaleString('en-US') + '–' + endIdx.toLocaleString('en-US') + '</b> من أصل <b class="mono">' + total.toLocaleString('en-US') + '</b> كرت (صفحة <b class="mono">' + page + '</b> من <b class="mono">' + totalPages + '</b>)</div>' +
        '<div class="pg-controls">' +
          '<button class="pg-btn" ' + (page <= 1 ? 'disabled' : '') + ' onclick="goToCardsPage(1)">الأولى</button>' +
          '<button class="pg-btn" ' + (page <= 1 ? 'disabled' : '') + ' onclick="goToCardsPage(' + (page - 1) + ')">السابق</button>' +
          numsHtml +
          '<button class="pg-btn" ' + (page >= totalPages ? 'disabled' : '') + ' onclick="goToCardsPage(' + (page + 1) + ')">التالي</button>' +
          '<button class="pg-btn" ' + (page >= totalPages ? 'disabled' : '') + ' onclick="goToCardsPage(' + totalPages + ')">الأخيرة</button>' +
          (totalPages > 3
            ? '<span class="pg-jump-wrap">انتقال: <input type="number" id="pg-jump-input" class="pg-jump-input" min="1" max="' + totalPages + '" value="' + page + '" onkeydown="onPgJumpKeydown(event)" /><button class="pg-btn" onclick="jumpToCardsPageInput()">ذهاب</button></span>'
            : '') +
        '</div>';
    }

    async function loadCardsDirectory() {
      const limitSelect = document.getElementById('cards-limit-select');
      if (limitSelect && String(limitSelect.value) !== String(cardsLimit)) {
        limitSelect.value = String(cardsLimit);
      }

      const f = getCurrentCardsFilters();
      const wrap = document.getElementById('cards-table-wrap');
      if (wrap) wrap.classList.add('is-loading');

      if (cardsFetchController) {
        try { cardsFetchController.abort(); } catch {}
      }
      cardsFetchController = new AbortController();

      try {
        const qs =
          'status=' + encodeURIComponent(f.status) +
          '&expiredReason=' + encodeURIComponent(f.expiredReason || 'ALL') +
          '&profileId=' + encodeURIComponent(f.profileId) +
          '&batchId=' + encodeURIComponent(f.batchId) +
          '&resellerId=' + encodeURIComponent(f.resellerId) +
          '&search=' + encodeURIComponent(f.search) +
          '&sort=' + encodeURIComponent(f.sort) +
          '&page=' + encodeURIComponent(cardsPage) +
          '&limit=' + encodeURIComponent(cardsLimit);

        const data = await api('/api/vouchers/cards?' + qs, { signal: cardsFetchController.signal });

        currentPageCards = data.cards || [];
        currentCardsPagination = data.pagination || {
          page: cardsPage,
          limit: cardsLimit,
          total: currentPageCards.length,
          totalPages: 1
        };
        cardsPage = currentCardsPagination.page || 1;
        if (data.statusCounts) updateCardsStatusCountsUI(data.statusCounts);
        if (data.expiredReasonCounts) updateExpiredReasonCountsUI(data.expiredReasonCounts);

        const totalFiltered = Number(currentCardsPagination.total || 0);
        document.getElementById('cards-count-label').textContent =
          'المعروض: ' + currentPageCards.length.toLocaleString('en-US') + ' | الإجمالي المطابق: ' + totalFiltered.toLocaleString('en-US') + ' كرت';

        const tbody = document.getElementById('cards-tbody');
        if (!currentPageCards.length) {
          tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; padding:28px; color:#94a3b8;">لا توجد كروت مطابقة للفلتر المحدد</td></tr>';
          renderCardsPagination();
          updateBulkSelectionUI();
          return;
        }

        tbody.innerHTML = currentPageCards.map((c, idx) => {
          let statusBadge = '';
          if (c.status === 'ACTIVE') {
            statusBadge = '<span class="tag tag-emerald">نشط</span>' +
              (c.is_online ? '<div style="margin-top:3px;"><span class="tag tag-emerald" style="font-size:10px; background:#dcfce7; color:#166534;">🟢 متصل الآن</span></div>' : '');
          } else if (c.status === 'UNUSED') {
            statusBadge = '<span class="tag tag-indigo">متاح (جديد)</span>';
          } else if (c.status === 'EXPIRED') {
            const primaryMap = {
              DATA: '📊 حجم البيانات',
              TIME: '⏱️ ساعات الاستخدام',
              VALIDITY: '📅 الصلاحية',
              OTHER: '📌 أخرى'
            };
            const primary = c.primary_expired_reason || (c.expired_by_data ? 'DATA' : c.expired_by_time ? 'TIME' : c.expired_by_validity ? 'VALIDITY' : 'OTHER');
            const secondary = [];
            if (primary !== 'TIME' && c.expired_by_time) secondary.push('الساعات');
            if (primary !== 'VALIDITY' && c.expired_by_validity) secondary.push('الصلاحية');
            if (primary !== 'DATA' && c.expired_by_data) secondary.push('البيانات');
            statusBadge = '<span class="tag tag-amber">منتهي</span>' +
              '<div style="margin-top:3px; font-size:10px; font-weight:700; color:#9a3412;">' +
              (primaryMap[primary] || '📌 أخرى') +
              (secondary.length ? ' <span style="color:#64748b; font-weight:600;">(+ ' + secondary.join('، ') + ')</span>' : '') +
              '</div>';
          } else {
            statusBadge = '<span class="tag tag-red">معطل</span>';
          }

          const upB = Number(c.used_upload_bytes) || 0;
          const downB = Number(c.used_download_bytes) || 0;
          const totalB = (c.used_total_bytes !== undefined && c.used_total_bytes !== null) ? Number(c.used_total_bytes) : (upB + downB);
          const firstUsedHtml = c.first_used_at ? formatDateTime(c.first_used_at) : 'لم يُستخدم';
          const expiryHtml = c.expires_at
            ? formatDateTime(c.expires_at)
            : (Number(c.validity_days) > 0 ? c.validity_days + ' يوم من أول دخول' : 'بدون انتهاء');
          const isChecked = selectAllFiltered || selectedCardUsernames.has(c.username);

          return \`
            <tr class="\${isChecked ? 'row-selected' : ''}">
              <td style="text-align:center;">
                <input type="checkbox" class="cards-checkbox card-row-cb" data-username="\${c.username}" \${isChecked ? 'checked' : ''} onclick="handleCardCheckboxClick(event, \${idx}, '\${c.username}')" />
              </td>
              <td>
                <button class="user-link" onclick="openUserModal('\${c.username}')" title="اضغط لعرض وتعديل تفاصيل الكرت">
                  👤 \${c.username}
                </button>
              </td>
              <td class="mono">\${c.cleartext_password}</td>
              <td>
                <b>\${c.profile_name || '-'}</b>
                \${c.profile_display_name && c.profile_display_name !== c.profile_name ? \`<span style="font-size:11px; color:#334155;"> (\${c.profile_display_name})</span>\` : ''}
                <span style="font-size:11px; color:#64748b;">(\${c.speed_limit ? c.speed_limit : 'Queues'})</span>
                \${Number(c.effective_simultaneous_use || 1) > 1 ? \`<span class="tag tag-indigo" style="font-size:10px; margin-right:4px;">👥 \${c.effective_simultaneous_use} أجهزة</span>\` : ''}
              </td>
              <td>\${statusBadge}</td>
              <td class="mono" dir="ltr" style="font-size:11.5px;">
                <div><b style="color:#4338ca;">\${formatBytes(totalB)}</b>\${c.data_limit_mb ? \` <span style="color:#64748b; font-size:10.5px;">/ \${formatQuotaMb(c.data_limit_mb)}</span>\` : ''}</div>
                <div style="font-size:10.5px; color:#64748b;">↓ \${formatBytes(downB)} | ↑ \${formatBytes(upB)}</div>
              </td>
              <td class="mono">\${formatUptime(c.used_uptime_seconds)}</td>
              <td style="font-size:11px; line-height:1.45;">
                <div>أول استخدام: <span class="mono" dir="ltr">\${firstUsedHtml}</span></div>
                <div style="color:#64748b;">الانتهاء: <span class="mono" dir="ltr">\${expiryHtml}</span></div>
              </td>
              <td class="mono" dir="ltr" style="font-size:11.5px;">
                \${c.modem_ip ? \`<b style="color:#0f172a;">\${c.modem_ip}</b> <span style="color:#64748b;">(\${c.modem_name})</span>\` : '<span style="color:#94a3b8;">لم يتصل بعد</span>'}
              </td>
              <td>\${c.reseller_username || 'admin'}</td>
              <td>\${renderFiveActionsHtml(c.username, c.is_online, c.status, 'dir')}</td>
            </tr>
          \`;
        }).join('');

        renderCardsPagination();
        updateBulkSelectionUI();
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        const tbody = document.getElementById('cards-tbody');
        if (tbody) {
          tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; padding:28px; color:#dc2626; font-weight:700;">⚠️ تعذر تحميل الكروت: ' + escapeHtml(e.message || 'خطأ في الخادم') + '</td></tr>';
        }
        const lbl = document.getElementById('cards-count-label');
        if (lbl) lbl.textContent = 'خطأ في التحميل';
        showToast('error', e.message || 'تعذر تحميل قائمة الكروت');
      } finally {
        if (wrap) wrap.classList.remove('is-loading');
      }
    }

    function buildBulkPayload(extra = {}) {
      if (selectAllFiltered) {
        return {
          selectAllFiltered: true,
          filters: getCurrentCardsFilters(),
          ...extra
        };
      }
      return {
        selectAllFiltered: false,
        usernames: Array.from(selectedCardUsernames),
        ...extra
      };
    }

    function closeBulkConfirmModal() {
      const m = document.getElementById('bulk-confirm-modal');
      if (m) m.classList.remove('open');
      pendingBulkContext = null;
    }

    async function openBulkConfirm(action, resetMode = 'FULL_RESET') {
      closeOpenResetMenus();
      const count = selectAllFiltered ? Number(currentCardsPagination.total || 0) : selectedCardUsernames.size;
      if (count === 0) {
        showToast('error', 'حدد كرتاً واحداً على الأقل أولاً');
        return;
      }

      const actionTitles = {
        delete: '🗑️ تأكيد الحذف الجماعي للكروت',
        disable: '🚫 تأكيد تعطيل الكروت المحددة',
        enable: '✅ تأكيد تمكين الكروت المحددة',
        disconnect: '⛔ تأكيد فصل الجلسات المتصلة (CoA)',
        reset: resetMode === 'MAC_ONLY'
          ? '🔓 تأكيد فك قفل الماك أدريس'
          : (resetMode === 'DATA_TIME' ? '📊 تأكيد تصفير الاستهلاك والوقت' : '♻️ تأكيد التصفير الشامل للكروت')
      };

      const titleEl = document.getElementById('bulk-confirm-title');
      const bodyEl = document.getElementById('bulk-confirm-body');
      const submitBtn = document.getElementById('bulk-confirm-submit-btn');
      const modal = document.getElementById('bulk-confirm-modal');

      titleEl.textContent = actionTitles[action] || 'تأكيد الإجراء الجماعي';
      bodyEl.innerHTML = '<div style="padding:12px 0; color:#64748b;">جاري فحص تفاصيل الكروت المحددة...</div>';
      submitBtn.disabled = true;
      submitBtn.className = 'btn ' + (action === 'delete' ? 'btn-danger' : (action === 'enable' ? 'btn-emerald' : 'btn-primary'));
      submitBtn.textContent = action === 'delete' ? '🗑️ حذف نهائي' : 'تنفيذ الإجراء';
      modal.classList.add('open');

      try {
        const basePayload = buildBulkPayload({ action, resetMode });
        const preview = await api('/api/vouchers/cards/bulk-preview', {
          method: 'POST',
          body: JSON.stringify(basePayload)
        });

        const bd = preview.breakdown || {};
        const activeOrOnline = Number(bd.ACTIVE || 0) > 0 || Number(preview.onlineCount || 0) > 0;
        const needsExtraConfirm = action === 'delete' && (preview.total > 50 || activeOrOnline);

        pendingBulkContext = {
          payload: basePayload,
          preview,
          needsExtraConfirm
        };

        let html = '<p>سيتم تطبيق الإجراء على <b class="mono">' + preview.total.toLocaleString('en-US') + '</b> كرت:</p>';
        html += '<div class="stat-chips-row">';
        if (bd.UNUSED) html += '<span class="stat-chip tag-indigo">🟦 متاح: ' + bd.UNUSED + '</span>';
        if (bd.ACTIVE) html += '<span class="stat-chip tag-emerald">🟩 نشط: ' + bd.ACTIVE + '</span>';
        if (bd.EXPIRED) html += '<span class="stat-chip tag-amber">🟧 منتهي: ' + bd.EXPIRED + '</span>';
        if (bd.DISABLED) html += '<span class="stat-chip tag-red">🟥 معطل: ' + bd.DISABLED + '</span>';
        if (preview.onlineCount) html += '<span class="stat-chip tag-emerald">📡 متصل الآن: ' + preview.onlineCount + '</span>';
        html += '</div>';

        if (activeOrOnline && (action === 'delete' || action === 'disable' || (action === 'reset' && resetMode === 'FULL_RESET'))) {
          html += '<div class="warn-box">⚠️ تنبيه: يوجد ضمن التحديد كروت نشطة أو متصلة حالياً (' + (preview.onlineCount || bd.ACTIVE) + '). سيتم فصل جلساتها تلقائياً.</div>';
          html += '<label class="check-row"><input type="checkbox" id="bulk-exclude-active" class="cards-checkbox" /><span>استثناء الكروت النشطة والمتصلة (تطبيق على البقية فقط: ' + preview.nonActiveCount + ' كرت)</span></label>';
        }

        if (needsExtraConfirm) {
          html += '<label class="check-row" style="color:#b91c1c;"><input type="checkbox" id="bulk-safety-check" class="cards-checkbox" /><span>أؤكد أنني أرغب في تنفيذ الحذف النهائي ولا يمكن التراجع عنه</span></label>';
        }

        bodyEl.innerHTML = html;
        submitBtn.disabled = preview.total === 0;
      } catch (e) {
        bodyEl.innerHTML = '<div class="warn-box" style="background:#fef2f2; border-color:#fecaca; color:#991b1b;">⚠️ ' + e.message + '</div>';
      }
    }

    async function executePendingBulkAction() {
      if (!pendingBulkContext) return;
      const safetyCb = document.getElementById('bulk-safety-check');
      if (pendingBulkContext.needsExtraConfirm && safetyCb && !safetyCb.checked) {
        showToast('error', 'يرجى تحديد مربع التأكيد أولاً لإتمام الحذف الجماعي');
        return;
      }

      const excludeActive = Boolean(document.getElementById('bulk-exclude-active')?.checked);
      const submitBtn = document.getElementById('bulk-confirm-submit-btn');
      const prevText = submitBtn.textContent;
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ جاري التنفيذ...';

      try {
        const res = await api('/api/vouchers/cards/bulk-action', {
          method: 'POST',
          body: JSON.stringify({
            ...pendingBulkContext.payload,
            excludeActive
          })
        });
        closeBulkConfirmModal();
        clearCardsSelection();
        showToast('success', res.message);
        await refreshAll();
      } catch (e) {
        showToast('error', e.message);
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
      }
    }

    function closeExpiredCleanupModal() {
      const m = document.getElementById('expired-cleanup-modal');
      if (m) m.classList.remove('open');
    }

    function openExpiredCleanupModal() {
      const cb = document.getElementById('expired-cleanup-confirm-check');
      if (cb) cb.checked = false;
      const sel = document.getElementById('expired-cleanup-days');
      if (sel) sel.value = '0';
      document.getElementById('expired-cleanup-modal').classList.add('open');
      updateExpiredCleanupPreview();
    }

    async function updateExpiredCleanupPreview() {
      const days = Number(document.getElementById('expired-cleanup-days')?.value || 0);
      const box = document.getElementById('expired-cleanup-preview');
      const btn = document.getElementById('expired-cleanup-submit-btn');
      box.textContent = 'جاري حساب الكروت المنتهية المطابقة...';
      btn.disabled = true;
      try {
        const filters = getCurrentCardsFilters({
          status: 'EXPIRED',
          expiredReason: currentExpiredReasonFilter,
          expiredOlderThanDays: days
        });
        const preview = await api('/api/vouchers/cards/bulk-preview', {
          method: 'POST',
          body: JSON.stringify({ selectAllFiltered: true, filters })
        });
        const scopeNames = {
          ALL: 'جميع الكروت المنتهية',
          TIME: 'المنتهية بسبب ساعات الاستخدام',
          VALIDITY: 'المنتهية بسبب الصلاحية',
          DATA: 'المنتهية بسبب حجم البيانات',
        };
        const scopeTxt = scopeNames[currentExpiredReasonFilter] || scopeNames.ALL;
        box.innerHTML = 'النطاق: <b>' + scopeTxt + '</b><br/>عدد الكروت المنتهية التي سيتم حذفها نهائياً: <b class="mono">' + preview.total.toLocaleString('en-US') + '</b> كرت';
        btn.disabled = preview.total === 0;
      } catch (e) {
        box.textContent = '⚠️ ' + e.message;
      }
    }

    async function executeExpiredCleanup() {
      const cb = document.getElementById('expired-cleanup-confirm-check');
      if (!cb || !cb.checked) {
        showToast('error', 'يرجى تحديد مربع تأكيد الحذف النهائي أولاً');
        return;
      }
      const days = Number(document.getElementById('expired-cleanup-days')?.value || 0);
      const btn = document.getElementById('expired-cleanup-submit-btn');
      btn.disabled = true;
      btn.textContent = '⏳ جاري التنظيف...';
      try {
        const filters = getCurrentCardsFilters({
          status: 'EXPIRED',
          expiredReason: currentExpiredReasonFilter,
          expiredOlderThanDays: days
        });
        const res = await api('/api/vouchers/cards/bulk-action', {
          method: 'POST',
          body: JSON.stringify({ action: 'delete', selectAllFiltered: true, filters })
        });
        closeExpiredCleanupModal();
        clearCardsSelection();
        showToast('success', res.message);
        await refreshAll();
      } catch (e) {
        showToast('error', e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '🗑️ حذف الكروت المنتهية';
      }
    }

    function csvEscapeCell(val) {
      const str = val === null || val === undefined ? '' : String(val);
      return '"' + str.replace(/"/g, '""') + '"';
    }

    async function exportSelectedCardsCsv() {
      const count = selectAllFiltered ? Number(currentCardsPagination.total || 0) : selectedCardUsernames.size;
      if (count === 0) {
        showToast('error', 'حدد كرتاً واحداً على الأقل للتصدير');
        return;
      }
      try {
        const data = await api('/api/vouchers/cards/export', {
          method: 'POST',
          body: JSON.stringify(buildBulkPayload())
        });
        const rows = data.cards || [];
        if (!rows.length) {
          showToast('error', 'لا توجد كروت متاحة للتصدير');
          return;
        }
        const headers = ['username', 'password', 'serial_number', 'status', 'profile', 'batch_code', 'reseller', 'first_used_at', 'expires_at', 'created_at'];
        const lines = [headers.join(',')];
        rows.forEach((c) => {
          lines.push([
            csvEscapeCell(c.username),
            csvEscapeCell(c.cleartext_password),
            csvEscapeCell(c.serial_number),
            csvEscapeCell(c.status),
            csvEscapeCell(c.profile_display_name || c.profile_name || ''),
            csvEscapeCell(c.batch_code || ''),
            csvEscapeCell(c.reseller_username || 'admin'),
            csvEscapeCell(c.first_used_at || ''),
            csvEscapeCell(c.expires_at || ''),
            csvEscapeCell(c.created_at || '')
          ].join(','));
        });
        const blob = new Blob(['\\uFEFF' + lines.join('\\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'radiuspro-cards-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('success', 'تم تصدير ' + rows.length + ' كرت إلى ملف CSV بنجاح');
      } catch (e) {
        showToast('error', e.message);
      }
    }

    let sessionsRefreshing = false;

    if (!window.__sessionsAutoRefresh) {
      window.__sessionsAutoRefresh = setInterval(() => {
        const tb = document.getElementById('sessions-tbody');
        if (!document.hidden && tb && tb.offsetParent !== null) {
          loadSessions().catch(() => {});
        }
      }, 10000);
    }

    async function loadSessions() {
      if (sessionsRefreshing) return;
      sessionsRefreshing = true;
      try {
        const q = document.getElementById('session-search')?.value || '';
        const sessData = await api('/api/sessions/active?search=' + encodeURIComponent(q));
        document.getElementById('nav-sessions-badge').textContent = sessData.count;
        const tbody = document.getElementById('sessions-tbody');
        if (!sessData.sessions.length) {
          tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:30px; color:#94a3b8;">لا توجد جلسات نشطة مطابقة حالياً</td></tr>';
          return;
        }
        tbody.innerHTML = sessData.sessions.map((s) => {
          const up = Number(s.acctinputoctets) || 0;
          const down = Number(s.acctoutputoctets) || 0;
          const total = (s.total_bytes !== undefined && s.total_bytes !== null) ? Number(s.total_bytes) : (up + down);
          return \`
            <tr>
              <td>
                <button class="user-link" onclick="openUserModal('\${s.username}')" title="اضغط لفتح تفاصيل المستخدم/الكرت">
                  👤 \${s.username}
                </button>
              </td>
              <td class="mono" dir="ltr">\${s.framedipaddress || '-'}</td>
              <td class="mono" dir="ltr" style="color:#475569;">\${s.callingstationid || '-'}</td>
              <td class="mono" dir="ltr">
                <span class="tag tag-emerald" style="font-size:11.5px;">
                  🌐 \${s.modem_ip || s.nasipaddress || '-'}
                </span>
                <span style="font-size:11px; color:#475569; margin-right:4px;">(\${s.modem_name || 'Main-AP'})</span>
              </td>
              <td><span class="tag tag-indigo mono">⏱️ \${formatUptime(s.acctsessiontime)}</span></td>
              <td class="mono" dir="ltr" style="color:#b45309;">⬆️ \${formatBytes(up)}</td>
              <td class="mono" dir="ltr" style="color:#047857;">⬇️ \${formatBytes(down)}</td>
              <td class="mono" dir="ltr"><b style="color:#4338ca;">\${formatBytes(total)}</b></td>
              <td>\${renderFiveActionsHtml(s.username, true, s.card_status || 'ACTIVE', 'sess')}</td>
            </tr>
          \`;
        }).join('');
      } finally {
        sessionsRefreshing = false;
      }
    }

    /**
     * Opens the MikroTik User Manager Style User Details Modal
     */
    async function openUserModal(username) {
      try {
        const data = await api('/api/vouchers/cards/' + encodeURIComponent(username));
        activeModalUsername = data.card.username;
        showModalSessions = false;
        renderUserModalContent(data);
        document.getElementById('user-details-modal').classList.add('open');
      } catch (e) {
        showToast('error', e.message);
      }
    }

    function closeUserModal() {
      document.getElementById('user-details-modal').classList.remove('open');
      activeModalUsername = null;
    }

    function toggleSec(secId) {
      const el = document.getElementById(secId);
      if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
    }

    function toggleUserSessionsTable() {
      showModalSessions = !showModalSessions;
      const box = document.getElementById('um-sessions-box');
      if (box) {
        box.style.display = showModalSessions ? 'block' : 'none';
        if (showModalSessions) box.scrollIntoView({ behavior: 'smooth' });
      }
    }

    function renderUserModalContent(data) {
      const c = data.card;
      const sessions = data.sessions || [];
      const profiles = data.availableProfiles || [];

      document.getElementById('um-modal-title').textContent = 'تفاصيل المستخدم — ' + c.username;
      document.getElementById('um-sessions-count').textContent = sessions.length;

      const transferLimitText = formatQuotaMb(c.data_limit_mb);
      const validityText = formatValidityDays(c.validity_days);
      const profileUptimeText = formatHoursFromSeconds(c.time_limit);
      const startTimeText = c.first_used_at ? formatDateTime(c.first_used_at) : 'لم يُستخدم بعد';
      const endTimeText = c.expires_at
        ? formatDateTime(c.expires_at)
        : (Number(c.validity_days) > 0 ? 'يبدأ عند أول دخول (' + c.validity_days + ' يوم)' : 'بدون انتهاء صلاحية');
      const remTimeText = c.remaining_seconds !== null && c.remaining_seconds !== undefined ? formatUptime(c.remaining_seconds) : 'غير محدود';
      const usedUploadBytes = Number(c.used_upload_bytes) || 0;
      const usedDownloadBytes = Number(c.used_download_bytes) || 0;
      const totalUsedBytes = (c.used_total_bytes !== undefined && c.used_total_bytes !== null)
        ? Number(c.used_total_bytes)
        : (usedUploadBytes + usedDownloadBytes);
      const totalQuotaBytes = c.data_limit_mb ? Number(c.data_limit_mb) * 1024 * 1024 : null;
      const remainingBytes = (c.remaining_bytes !== undefined && c.remaining_bytes !== null)
        ? Number(c.remaining_bytes)
        : (totalQuotaBytes !== null ? Math.max(0, totalQuotaBytes - totalUsedBytes) : null);
      const remainingBytesText = c.data_limit_mb
        ? formatBytes(remainingBytes) + ' / ' + formatQuotaMb(c.data_limit_mb)
        : 'غير محدود';

      document.getElementById('um-modal-body').innerHTML = \`
        <!-- 1. الرئيسي (Main) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-main')">▼ الرئيسي</div>
          <div class="um-sec-content" id="um-sec-main">
            <div class="um-row">
              <div class="um-label">:اسم المستخدم</div>
              <div><input type="text" id="um-edit-username" class="um-input" dir="ltr" value="\${c.username}" /></div>
            </div>
            <div class="um-row">
              <div class="um-label">:كلمة المرور</div>
              <div><input type="text" id="um-edit-password" class="um-input" dir="ltr" value="\${c.cleartext_password}" /></div>
            </div>
            <div class="um-row">
              <div class="um-label">:تعطيل</div>
              <div><input type="checkbox" id="um-edit-disabled" \${c.status === 'DISABLED' ? 'checked' : ''} style="width:17px; height:17px;" /></div>
            </div>
            <div class="um-row">
              <div class="um-label">:المالك</div>
              <div class="um-val mono">\${c.reseller_username || 'admin'}</div>
            </div>
          </div>
        </div>

        <!-- 2. الملف المستخدم (Active Profile) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-prof')">▲ الملف المستخدم</div>
          <div class="um-sec-content" id="um-sec-prof">
            <div class="um-row">
              <div class="um-label">:الباقة المرتبطة</div>
              <div class="um-val mono"><b>\${c.profile_name || '-'}</b> (\${c.profile_display_name || '-'})</div>
            </div>
            <div class="um-row">
              <div class="um-label">:تاريخ أول استخدام</div>
              <div class="um-val mono" dir="ltr">\${startTimeText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:تاريخ الانتهاء</div>
              <div class="um-val mono" dir="ltr">\${endTimeText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:وقت الاستخدام الفعلي للباقة</div>
              <div class="um-val">\${profileUptimeText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:الوقت المتبقي</div>
              <div class="um-val mono" dir="ltr">\${remTimeText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:الكوتا الإجمالية (النقل)</div>
              <div class="um-val mono" dir="ltr">\${transferLimitText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:صلاحية الكارت من أول استخدام</div>
              <div class="um-val">\${validityText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">Rate limit:</div>
              <div>
                <input type="text" id="um-edit-ratelimit" class="um-input" dir="ltr" value="\${c.speed_limit || ''}" placeholder="فارغ = حسب الباقة أو Queues في المايكروتك" />
              </div>
            </div>
          </div>
        </div>

        <!-- 3. القيود (Constraints) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-const')">▼ القيود & Wireless & المعلومات الخاصة</div>
          <div class="um-sec-content" id="um-sec-const">
            <div class="um-row">
              <div class="um-label">:عدد المستخدمين / الأجهزة المسموحة</div>
              <div>
                <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                  <input type="number" id="um-edit-sim-use" class="um-input" min="1" max="200" style="flex:1 1 180px;" value="\${c.custom_simultaneous_use || ''}" placeholder="فارغ = حسب الباقة (\${c.profile_simultaneous_use || 1} جهاز)" />
                  <button type="button" class="btn btn-light btn-xs" onclick="document.getElementById('um-edit-sim-use').value=''">حسب الباقة</button>
                </div>
                <div style="font-size:11px; color:#4338ca; font-weight:700; margin-top:4px;">
                  المفعل حالياً: \${c.effective_simultaneous_use || c.profile_simultaneous_use || 1} جهاز | المتصلون الآن: \${Number(c.active_sessions_count || 0)} / \${c.effective_simultaneous_use || c.profile_simultaneous_use || 1}
                </div>
                <div style="font-size:10.5px; color:#64748b; margin-top:2px;">
                  عند السماح لأكثر من جهاز، اترك حقل "قفل الماك" أدناه فارغاً حتى لا ينحصر الكرت في جهاز واحد.
                </div>
              </div>
            </div>
            <div class="um-row">
              <div class="um-label">:قفل الماك (Caller-ID)</div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <input type="text" id="um-edit-mac" class="um-input" dir="ltr" style="flex:1 1 180px;" value="\${c.bound_mac || ''}" placeholder="فارغ = يسمح لأي جهاز" />
                <button type="button" class="btn btn-light btn-xs" onclick="document.getElementById('um-edit-mac').value=''">فك القفل</button>
              </div>
            </div>
            <div class="um-row">
              <div class="um-label">:ملاحظات الكرت</div>
              <div><input type="text" id="um-edit-notes" class="um-input" value="\${c.notes || ''}" /></div>
            </div>
          </div>
        </div>

        <!-- 4. الاحصائيات (Statistics) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-stats')">▲ الاحصائيات</div>
          <div class="um-sec-content" id="um-sec-stats">
            <div class="um-row">
              <div class="um-label">:الرفع المستخدم</div>
              <div class="um-val mono" dir="ltr">\${formatBytes(usedUploadBytes)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:التحميل المستخدم</div>
              <div class="um-val mono" dir="ltr">\${formatBytes(usedDownloadBytes)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:الاستهلاك الإجمالي (تحميل + رفع)</div>
              <div class="um-val mono" dir="ltr" style="color:#4338ca; font-weight:800;">\${formatBytes(totalUsedBytes)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:الرصيد المتبقي من البيانات</div>
              <div class="um-val mono" dir="ltr" style="color:#059669; font-weight:800;">\${remainingBytesText}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:الوقت المستخدم</div>
              <div class="um-val mono" dir="ltr">\${formatUptime(c.used_uptime_seconds)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:آخر آي بي مستخدم</div>
              <div class="um-val mono" dir="ltr">\${c.last_ip}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:آخر ماك أدريس مستخدم</div>
              <div class="um-val mono" dir="ltr">\${c.last_mac}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:آي بي المودم / الأكسس بوينت</div>
              <div class="um-val mono" dir="ltr" style="color:#059669; font-weight:800;">\${c.modem_ip} (\${c.modem_name})</div>
            </div>
            <div class="um-row">
              <div class="um-label">:حتى الوقت</div>
              <div class="um-val">\${c.last_seen}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:اجمالي الوقت المتبقي</div>
              <div class="um-val mono" dir="ltr">\${remTimeText}</div>
            </div>
          </div>
        </div>

        <!-- 5. الفواتير (Billing) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-bill')">▲ الفواتير</div>
          <div class="um-sec-content" id="um-sec-bill">
            <div class="um-row">
              <div class="um-label">:المال المدفوع</div>
              <div class="um-val mono" dir="ltr">\${Number(c.price || 0).toFixed(2)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:المال المستخدم</div>
              <div class="um-val mono" dir="ltr">\${Number(c.price || 0).toFixed(2)}</div>
            </div>
            <div class="um-row">
              <div class="um-label">:المال المتبقي</div>
              <div class="um-val mono" dir="ltr">0.00</div>
            </div>
          </div>
        </div>

        <!-- 6. اجمالي الملفات (Profiles Assignment) -->
        <div class="um-section">
          <div class="um-sec-title" onclick="toggleSec('um-sec-allprof')">▲ اجمالي الملفات</div>
          <div class="um-sec-content" id="um-sec-allprof">
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
              <span><b>\${c.profile_name}</b> :مفعل</span>
              <span class="tag tag-emerald">الباقة الفعالة</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="font-size:12px; font-weight:700;">تغيير أو ترقية الباقة (+):</span>
              <select id="um-edit-profile" class="um-input" style="max-width:100%; flex:1 1 220px;">
                \${profiles.map((p) => \`
                  <option value="\${p.id}" \${p.id === c.profile_id ? 'selected' : ''}>
                    \${p.name} (\${Number(p.price).toFixed(2)}) - \${p.display_name}
                  </option>
                \`).join('')}
              </select>
            </div>
          </div>
        </div>

        <!-- 7. جدول الجلسات الخاصة بالكرت (Card Sessions History) -->
        <div id="um-sessions-box" style="display:none; margin-top:14px; background:#fff; border:1px solid #94a3b8; border-radius:6px; padding:10px;">
          <div style="font-weight:800; margin-bottom:8px; color:#1e1b4b;">📊 سجل الجلسات الخاصة بالكرت (\${c.username}) في جدول radacct:</div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>وقت البدء</th>
                  <th>وقت التوقف</th>
                  <th>المدة</th>
                  <th>IP المشترك</th>
                  <th>الماك</th>
                  <th>IP المودم / AP</th>
                  <th>التحميل / الرفع</th>
                </tr>
              </thead>
              <tbody>
                \${sessions.length === 0
                  ? '<tr><td colspan="7" style="text-align:center; padding:14px;">لا توجد جلسات مسجلة لهذا الكرت بعد</td></tr>'
                  : sessions.map((s) => \`
                      <tr>
                        <td class="mono" dir="ltr" style="font-size:11px;">\${new Date(s.acctstarttime).toLocaleString('en-US')}</td>
                        <td class="mono" dir="ltr" style="font-size:11px;">\${s.acctstoptime ? new Date(s.acctstoptime).toLocaleString('en-US') : '<span class="tag tag-emerald">متصل الآن</span>'}</td>
                        <td class="mono">\${formatUptime(s.acctsessiontime)}</td>
                        <td class="mono" dir="ltr">\${s.framedipaddress}</td>
                        <td class="mono" dir="ltr">\${s.callingstationid}</td>
                        <td class="mono" dir="ltr"><b>\${s.modem_ip || s.nasipaddress}</b> (\${s.modem_name || '-'})</td>
                        <td class="mono" dir="ltr">↓ \${formatMib(s.acctoutputoctets)} | ↑ \${formatMib(s.acctinputoctets)}</td>
                      </tr>
                    \`).join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      \`;

      document.getElementById('um-footer-actions').innerHTML = renderFiveActionsHtml(c.username, c.is_online, c.status, 'modal');
    }

    async function saveUserDetails() {
      if (!activeModalUsername) return;
      try {
        const simRaw = document.getElementById('um-edit-sim-use')?.value ?? '';
        const simUse = String(simRaw).trim() === '' ? null : Number(simRaw);
        const payload = {
          username: document.getElementById('um-edit-username').value,
          cleartext_password: document.getElementById('um-edit-password').value,
          is_disabled: document.getElementById('um-edit-disabled').checked,
          custom_rate_limit: document.getElementById('um-edit-ratelimit').value,
          bound_mac: document.getElementById('um-edit-mac').value,
          notes: document.getElementById('um-edit-notes').value,
          profile_id: Number(document.getElementById('um-edit-profile').value),
          simultaneous_use: simUse
        };
        const updated = await api('/api/vouchers/cards/' + encodeURIComponent(activeModalUsername), {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        activeModalUsername = updated.card.username;
        renderUserModalContent(updated);
        showToast('success', 'تم حفظ تعديلات الكرت (' + activeModalUsername + ') في جداول FreeRADIUS بنجاح!');
        refreshAll();
      } catch (e) {
        showToast('error', e.message);
      }
    }

    async function simulateNewSession() {
      try {
        const s = await api('/api/sessions/simulate', { method: 'POST' });
        showToast('success', 'تمت محاكاة دخول مشترك جديد (' + s.username + ') عبر المودم ' + s.modem_ip);
        refreshAll();
      } catch (e) {
        showToast('error', e.message);
      }
    }

    function escapeHtml(str) {
      return String(str == null ? '' : str)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    function clampNum(val, min, max) {
      const n = Number(val);
      if (Number.isNaN(n)) return min;
      return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
    }

    function createClientDefaultLayout(mode) {
      const isClassic = mode === 'CLASSIC_CARD';
      return {
        version: 1,
        page: {
          size: 'A4',
          orientation: 'portrait',
          marginTopMm: 6,
          marginRightMm: 6,
          marginBottomMm: 6,
          marginLeftMm: 6,
          cols: isClassic ? 4 : 3,
          rows: isClassic ? 10 : 9,
          gapXMm: 2,
          gapYMm: 2,
          showCutMarks: !isClassic,
          fitMode: isClassic ? 'FILL_GRID' : 'ASPECT_LOCKED'
        },
        card: {
          networkName: 'شبكة صبر ماكس',
          supportPhone: '770034372',
          backgroundColor: '#ffffff',
          borderRadiusMm: 1.5,
          borderColor: '#cbd5e1',
          borderStyle: isClassic ? 'dashed' : 'none',
          codeGrouping: 'NONE'
        },
        qrConfig: {
          contentMode: 'AUTO_LOGIN_URL',
          customUrlTemplate: DEFAULT_QR_URL_TEMPLATE,
          wifiSsid: '',
          wifiEncryption: 'nopass',
          wifiPassword: ''
        },
        elements: [
          { id: 'el_qr', type: 'qr', visible: true, xPct: isClassic ? 67 : 24.5, yPct: isClassic ? 24 : 27, wPct: isClassic ? 28 : 18.5, hPct: isClassic ? 52 : 45, fgColor: '#0f172a', bgColor: '#ffffff', qrMargin: 1, ecc: 'M' },
          { id: 'el_pin', type: 'username', visible: true, xPct: isClassic ? 4 : 47, yPct: isClassic ? 40 : 50, wPct: isClassic ? 60 : 33, hPct: isClassic ? 26 : 18, fontFamily: 'Cairo, Tahoma, monospace', fontSizeCqw: isClassic ? 6.8 : 4.5, fontWeight: '800', color: '#0b2545', bgColor: isClassic ? '#f1f5f9' : 'transparent', align: 'center', direction: 'ltr', letterSpacingEm: 0.04, prefixText: '', suffixText: '' },
          { id: 'el_pass', type: 'password', visible: false, xPct: isClassic ? 4 : 47, yPct: isClassic ? 64 : 69, wPct: isClassic ? 60 : 29, hPct: isClassic ? 16 : 12, fontFamily: 'monospace', fontSizeCqw: 4.2, fontWeight: '700', color: '#334155', bgColor: 'transparent', align: 'center', direction: 'ltr', letterSpacingEm: 0.04, prefixText: 'كلمة المرور: ', suffixText: '' },
          { id: 'el_serial', type: 'serial', visible: isClassic, xPct: isClassic ? 4 : 70, yPct: isClassic ? 84 : 86, wPct: isClassic ? 46 : 24, hPct: isClassic ? 12 : 10, fontFamily: 'monospace', fontSizeCqw: isClassic ? 3.2 : 2.8, fontWeight: '600', color: '#64748b', bgColor: 'transparent', align: isClassic ? 'left' : 'right', direction: 'ltr', letterSpacingEm: 0, prefixText: '', suffixText: '' },
          { id: 'el_profile', type: 'profile_name', visible: isClassic, xPct: 4, yPct: 22, wPct: 60, hPct: 16, fontFamily: 'Cairo, Tahoma, sans-serif', fontSizeCqw: 4.0, fontWeight: '700', color: '#475569', bgColor: 'transparent', align: 'right', direction: 'rtl', letterSpacingEm: 0, prefixText: '', suffixText: '' },
          { id: 'el_price', type: 'price', visible: isClassic, xPct: 4, yPct: 4, wPct: 24, hPct: 15, fontFamily: 'Cairo, Tahoma, sans-serif', fontSizeCqw: 4.0, fontWeight: '800', color: '#ffffff', bgColor: '#0f172a', align: 'center', direction: 'rtl', letterSpacingEm: 0, prefixText: '', suffixText: ' ر.ي' },
          { id: 'el_data', type: 'data_limit', visible: false, xPct: 4, yPct: 48, wPct: 22, hPct: 14, fontFamily: 'Cairo, Tahoma, sans-serif', fontSizeCqw: 4.2, fontWeight: '800', color: '#0f172a', bgColor: 'transparent', align: 'center', direction: 'rtl', letterSpacingEm: 0, prefixText: '', suffixText: '' },
          { id: 'el_validity', type: 'validity', visible: false, xPct: 4, yPct: 68, wPct: 22, hPct: 14, fontFamily: 'Cairo, Tahoma, sans-serif', fontSizeCqw: 3.8, fontWeight: '700', color: '#334155', bgColor: 'transparent', align: 'center', direction: 'rtl', letterSpacingEm: 0, prefixText: 'الصلاحية: ', suffixText: '' },
          { id: 'el_speed', type: 'speed_limit', visible: false, xPct: 30, yPct: 78, wPct: 30, hPct: 12, fontFamily: 'monospace', fontSizeCqw: 3.4, fontWeight: '700', color: '#4338ca', bgColor: 'transparent', align: 'center', direction: 'ltr', letterSpacingEm: 0, prefixText: '', suffixText: '' },
          { id: 'el_custom', type: 'custom_text', visible: isClassic, xPct: isClassic ? 30 : 4, yPct: isClassic ? 4 : 84, wPct: isClassic ? 66 : 40, hPct: isClassic ? 15 : 12, fontFamily: 'Cairo, Tahoma, sans-serif', fontSizeCqw: isClassic ? 4.3 : 3.4, fontWeight: '800', color: '#0f172a', bgColor: 'transparent', align: isClassic ? 'right' : 'center', direction: 'rtl', letterSpacingEm: 0, prefixText: '', suffixText: '', customText: isClassic ? '{{networkName}}' : 'دعم فني: 770034372' }
        ]
      };
    }

    function normalizeTemplateObject(tpl) {
      const mode = tpl && tpl.mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY';
      const def = createClientDefaultLayout(mode);
      const rawLayout = (tpl && tpl.layout) || {};
      const page = Object.assign({}, def.page, rawLayout.page || {});
      const card = Object.assign({}, def.card, rawLayout.card || {});
      const qrConfig = Object.assign({}, def.qrConfig, rawLayout.qrConfig || {});
      const incomingEls = Array.isArray(rawLayout.elements) ? rawLayout.elements : [];
      const mergedEls = def.elements.map((defEl) => {
        const found = incomingEls.find((e) => e.id === defEl.id || e.type === defEl.type);
        return found ? Object.assign({}, defEl, found) : Object.assign({}, defEl);
      });
      incomingEls.forEach((inc) => {
        if (!mergedEls.some((m) => m.id === inc.id)) {
          mergedEls.push(Object.assign({}, inc));
        }
      });
      return Object.assign({}, tpl || {}, {
        mode,
        layout: {
          version: 1,
          page,
          card,
          qrConfig,
          elements: mergedEls,
        },
      });
    }

    function getActiveTemplate() {
      const found = currentTemplates.find((t) => Number(t.id) === Number(activeTemplateId));
      if (found) return normalizeTemplateObject(found);
      if (currentTemplates.length > 0) {
        const def = currentTemplates.find((t) => t.is_default) || currentTemplates[0];
        activeTemplateId = def.id;
        return normalizeTemplateObject(def);
      }
      return normalizeTemplateObject({
        id: 0,
        name: 'القالب الافتراضي المرن',
        mode: 'CLASSIC_CARD',
        layout: createClientDefaultLayout('CLASSIC_CARD'),
      });
    }

    function generateQrSvg(text, opts) {
      const options = opts || {};
      const ecc = options.ecc || 'M';
      const margin = Math.max(0, Math.min(4, Number(options.qrMargin != null ? options.qrMargin : 1)));
      const fg = options.fgColor || '#0f172a';
      const bg = options.bgColor || '#ffffff';
      const cacheKey = text + '|' + ecc + '|' + margin + '|' + fg + '|' + bg;
      if (qrSvgCache.has(cacheKey)) return qrSvgCache.get(cacheKey);

      if (typeof window.qrcode !== 'function') {
        return '<svg viewBox="0 0 21 21" preserveAspectRatio="xMidYMid meet"><rect width="21" height="21" fill="#f1f5f9"/></svg>';
      }
      if (window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs['UTF-8']) {
        window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
      }
      let qr;
      try {
        qr = window.qrcode(0, ecc);
        qr.addData(String(text || ''));
        qr.make();
      } catch {
        qr = window.qrcode(0, 'L');
        qr.addData(String(text || '').slice(0, 120));
        qr.make();
      }
      const count = qr.getModuleCount();
      const total = count + margin * 2;
      let pathD = '';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.isDark(r, c)) {
            pathD += 'M' + (c + margin) + ',' + (r + margin) + 'h1v1h-1z';
          }
        }
      }
      const bgRect = bg && bg !== 'transparent'
        ? '<rect width="' + total + '" height="' + total + '" fill="' + escapeHtml(bg) + '"/>'
        : '';
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '" preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges">' +
        bgRect +
        '<path d="' + pathD + '" fill="' + escapeHtml(fg) + '"/>' +
        '</svg>';
      if (qrSvgCache.size > 2000) qrSvgCache.clear();
      qrSvgCache.set(cacheKey, svg);
      return svg;
    }

    function buildQrContent(card, template) {
      const qrCfg = (template.layout && template.layout.qrConfig) || {};
      const mode = qrCfg.contentMode || 'AUTO_LOGIN_URL';
      if (mode === 'RAW_PIN') {
        return String(card.username || '');
      }
      if (mode === 'WIFI') {
        const ssid = String(qrCfg.wifiSsid || (template.layout.card && template.layout.card.networkName) || 'Hotspot');
        const enc = String(qrCfg.wifiEncryption || 'nopass');
        const pass = String(qrCfg.wifiPassword || '');
        return 'WIFI:T:' + enc + ';S:' + ssid + ';P:' + pass + ';;';
      }
      let urlTpl = String(qrCfg.customUrlTemplate || DEFAULT_QR_URL_TEMPLATE).trim();
      if (!urlTpl) urlTpl = DEFAULT_QR_URL_TEMPLATE;
      const uEnc = encodeURIComponent(card.username || '');
      const pEnc = encodeURIComponent(card.cleartextPassword || '');
      if (urlTpl.includes('{{username}}') || urlTpl.includes('{{password}}')) {
        return urlTpl.split('{{username}}').join(uEnc).split('{{password}}').join(pEnc);
      }
      const sep = urlTpl.includes('?') ? '&' : '?';
      return urlTpl + sep + 'username=' + uEnc + '&password=' + pEnc;
    }

    function formatCardCode(code, grouping) {
      const raw = String(code || '');
      if (!grouping || grouping === 'NONE') return raw;
      const sep = grouping === 'DASH_4' ? '-' : ' ';
      let out = '';
      for (let i = 0; i < raw.length; i += 4) {
        if (i > 0) out += sep;
        out += raw.slice(i, i + 4);
      }
      return out;
    }

    function computeSheetMetrics(template) {
      const page = (template.layout && template.layout.page) || {};
      const orientation = page.orientation === 'landscape' ? 'landscape' : 'portrait';
      const pageW = orientation === 'landscape' ? 297 : 210;
      const pageH = orientation === 'landscape' ? 210 : 297;
      const cols = Math.max(1, Math.min(8, Number(page.cols) || 3));
      const rows = Math.max(1, Math.min(15, Number(page.rows) || 9));
      const marginTop = Math.max(0, Number(page.marginTopMm != null ? page.marginTopMm : 6));
      const marginRight = Math.max(0, Number(page.marginRightMm != null ? page.marginRightMm : 6));
      const marginBottom = Math.max(0, Number(page.marginBottomMm != null ? page.marginBottomMm : 6));
      const marginLeft = Math.max(0, Number(page.marginLeftMm != null ? page.marginLeftMm : 6));
      const gapX = Math.max(0, Number(page.gapXMm != null ? page.gapXMm : 2));
      const gapY = Math.max(0, Number(page.gapYMm != null ? page.gapYMm : 2));

      const availW = Math.max(20, pageW - marginLeft - marginRight - (cols - 1) * gapX);
      const availH = Math.max(20, pageH - marginTop - marginBottom - (rows - 1) * gapY);
      const cellW = availW / cols;
      const cellH = availH / rows;

      let cardWidthMm = cellW;
      let cardHeightMm = cellH;
      const fitMode = page.fitMode || 'ASPECT_LOCKED';
      if (fitMode === 'ASPECT_LOCKED' && template.image_width && template.image_height) {
        const aspect = Number(template.image_width) / Number(template.image_height);
        if (aspect > 0) {
          cardWidthMm = cellW;
          cardHeightMm = cardWidthMm / aspect;
          if (cardHeightMm > cellH) {
            cardHeightMm = cellH;
            cardWidthMm = cardHeightMm * aspect;
          }
        }
      }
      return {
        orientation,
        pageW,
        pageH,
        cols,
        rows,
        perPage: cols * rows,
        marginTop,
        marginRight,
        marginBottom,
        marginLeft,
        gapX,
        gapY,
        cellW,
        cellH,
        cardWidthMm,
        cardHeightMm,
      };
    }

    function getElementDisplayText(el, card, batch, template) {
      const cardCfg = (template.layout && template.layout.card) || {};
      const brandName = (document.getElementById('brand-name') && template.mode === 'CLASSIC_CARD')
        ? document.getElementById('brand-name').value
        : (cardCfg.networkName || 'شبكة صبر ماكس');
      const brandPhone = (document.getElementById('brand-phone') && template.mode === 'CLASSIC_CARD')
        ? document.getElementById('brand-phone').value
        : (cardCfg.supportPhone || '770034372');

      let core = '';
      if (el.type === 'username') {
        core = formatCardCode(card.username, cardCfg.codeGrouping || 'NONE');
      } else if (el.type === 'password') {
        core = String(card.cleartextPassword || '');
      } else if (el.type === 'serial') {
        core = String(card.serialNumber || '');
      } else if (el.type === 'profile_name') {
        core = String(batch.profile_display_name || '');
      } else if (el.type === 'price') {
        core = batch.price != null ? String(batch.price) : '';
      } else if (el.type === 'data_limit') {
        const mb = Number(batch.data_limit_mb || 0);
        core = mb > 0 ? (mb >= 1024 ? (Number.isInteger(mb / 1024) ? (mb / 1024) + ' GB' : (mb / 1024).toFixed(1) + ' GB') : mb + ' ميجا') : 'مفتوح';
      } else if (el.type === 'validity') {
        const days = Number(batch.validity_days || 0);
        core = days > 0 ? days + (days === 1 ? ' يوم' : (days <= 10 ? ' أيام' : ' يوم')) : 'مفتوح';
      } else if (el.type === 'speed_limit') {
        core = String(batch.speed_limit || 'Queues');
      } else if (el.type === 'custom_text') {
        core = String(el.customText || '')
          .split('{{networkName}}').join(brandName)
          .split('{{supportPhone}}').join(brandPhone);
      }
      return String(el.prefixText || '') + core + String(el.suffixText || '');
    }

    function renderSingleCardInnerHtml(card, batch, template, isStudio) {
      const cardCfg = (template.layout && template.layout.card) || {};
      const elements = (template.layout && template.layout.elements) || [];
      const bgImgSrc = template._previewImageSrc || template.image_path || '';
      const bgHtml = (template.mode === 'IMAGE_OVERLAY' && bgImgSrc)
        ? '<img class="tpl-card-bg" src="' + escapeHtml(bgImgSrc) + '" alt="Template" />'
        : '';

      const elsHtml = elements.map((el) => {
        if (!el.visible) return '';
        if (!isStudio && el.type === 'password' && batch.voucher_type === 'PIN_ONLY' && !el.forceShowForPin) {
          return '';
        }
        const posStyle = 'left:' + Number(el.xPct).toFixed(2) + '%; top:' + Number(el.yPct).toFixed(2) + '%; width:' + Number(el.wPct).toFixed(2) + '%; height:' + Number(el.hPct).toFixed(2) + '%;';
        let innerHtml = '';
        if (el.type === 'qr') {
          const qrVal = buildQrContent(card, template);
          const svg = generateQrSvg(qrVal, el);
          innerHtml = '<div class="tpl-qr-box" style="border-radius:4%;">' + svg + '</div>';
        } else {
          const textVal = getElementDisplayText(el, card, batch, template);
          const justify = el.align === 'left' ? 'flex-start' : (el.align === 'right' ? 'flex-end' : 'center');
          const bgCol = el.bgColor && el.bgColor !== 'transparent' ? el.bgColor : 'transparent';
          innerHtml = '<div style="width:100%; height:100%; display:flex; align-items:center; justify-content:' + justify + '; text-align:' + escapeHtml(el.align || 'center') + '; direction:' + escapeHtml(el.direction || 'rtl') + '; font-family:' + escapeHtml(el.fontFamily || 'Cairo, Tahoma, sans-serif') + '; font-size:' + Number(el.fontSizeCqw || 5).toFixed(2) + 'cqw; font-weight:' + escapeHtml(el.fontWeight || '700') + '; color:' + escapeHtml(el.color || '#0f172a') + '; background:' + escapeHtml(bgCol) + '; letter-spacing:' + Number(el.letterSpacingEm || 0) + 'em; border-radius:4px; padding:0 2%; box-sizing:border-box;">' +
            '<span style="overflow:hidden; text-overflow:ellipsis; max-width:100%;">' + escapeHtml(textVal) + '</span>' +
            '</div>';
        }

        if (isStudio) {
          const isSel = el.id === studioSelectedElId;
          return '<div class="studio-el' + (isSel ? ' selected' : '') + '" data-el-id="' + escapeHtml(el.id) + '" style="' + posStyle + '">' +
            innerHtml +
            '<span class="resize-handle nw" data-handle="nw"></span>' +
            '<span class="resize-handle ne" data-handle="ne"></span>' +
            '<span class="resize-handle sw" data-handle="sw"></span>' +
            '<span class="resize-handle se" data-handle="se"></span>' +
            '</div>';
        }
        return '<div class="tpl-el" style="' + posStyle + '">' + innerHtml + '</div>';
      }).join('');

      const snapGuides = isStudio
        ? '<div class="snap-guide-v" id="studio-snap-v"></div><div class="snap-guide-h" id="studio-snap-h"></div>'
        : '';

      return bgHtml + elsHtml + snapGuides;
    }

    function renderTemplatePicker() {
      const container = document.getElementById('tpl-picker-list');
      if (!container) return;
      const tplActive = getActiveTemplate();
      if (currentTemplates.length === 0) {
        container.innerHTML = '<div style="padding:12px; color:#64748b; font-size:12px;">لا توجد قوالب محفوظة بعد — اضغط "+ قالب جديد / رفع صورة"</div>';
      } else {
        container.innerHTML = currentTemplates.map((t) => {
          const isActive = Number(t.id) === Number(tplActive.id);
          const canEdit = currentActorRole === 'SUPER_ADMIN' || (t.reseller_id !== null && Number(t.reseller_id) === Number(currentActorId));
          const previewHtml = t.image_path
            ? '<img src="' + escapeHtml(t.image_path) + '" alt="' + escapeHtml(t.name) + '" />'
            : '<span>📄 قالب مرن بدون خلفية</span>';
          return \`
            <div class="tpl-thumb-card \${isActive ? 'active' : ''}" onclick="selectPrintTemplate(\${t.id})">
              <div class="tpl-thumb-preview">\${previewHtml}</div>
              <div style="font-weight:800; font-size:12.5px; color:#0f172a; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                \${isActive ? '✅ ' : ''}\${escapeHtml(t.name)}
              </div>
              <div style="display:flex; gap:4px; flex-wrap:wrap; font-size:10.5px;">
                \${t.profile_display_name ? \`<span class="tag tag-indigo">🔗 \${escapeHtml(t.profile_display_name)}</span>\` : ''}
                \${t.reseller_id ? '<span class="tag tag-amber">خاص بالموزع</span>' : '<span class="tag tag-emerald">عام</span>'}
              </div>
              <div class="tpl-thumb-actions" onclick="event.stopPropagation()">
                \${canEdit ? \`<button type="button" class="btn btn-light btn-xs" onclick="openTemplateStudio(\${t.id})">✏️ تعديل</button>\` : ''}
                <button type="button" class="btn btn-light btn-xs" onclick="cloneAndSwapTemplate(\${t.id})" title="نسخ القالب وتبديل صورة الخلفية">📋 نسخ وتبديل</button>
                \${canEdit && currentTemplates.length > 1 ? \`<button type="button" class="btn btn-danger btn-xs" onclick="deleteTemplateById(\${t.id})">🗑️</button>\` : ''}
              </div>
            </div>
          \`;
        }).join('');
      }
      syncQuickTemplateBar(tplActive);
    }

    function syncQuickTemplateBar(tpl) {
      const nameEl = document.getElementById('active-tpl-name');
      const metricsEl = document.getElementById('active-tpl-metrics');
      const orientEl = document.getElementById('quick-tpl-orientation');
      const cutEl = document.getElementById('quick-tpl-cutmarks');
      const urlEl = document.getElementById('brand-url');
      const classicWrap = document.getElementById('classic-brand-fields');
      if (!tpl) return;

      const m = computeSheetMetrics(tpl);
      if (nameEl) nameEl.textContent = tpl.name || '-';
      if (metricsEl) metricsEl.textContent = m.cols + '×' + m.rows + ' (' + m.perPage + '/صفحة) • ' + m.cardWidthMm.toFixed(1) + '×' + m.cardHeightMm.toFixed(1) + 'mm';
      if (orientEl) orientEl.value = m.orientation;
      if (cutEl) cutEl.checked = Boolean(tpl.layout.page.showCutMarks);
      if (urlEl && tpl.layout.qrConfig) {
        urlEl.value = tpl.layout.qrConfig.customUrlTemplate || DEFAULT_QR_URL_TEMPLATE;
      }
      if (classicWrap) {
        classicWrap.style.display = tpl.mode === 'CLASSIC_CARD' ? 'block' : 'none';
      }
    }

    function selectPrintTemplate(id) {
      activeTemplateId = Number(id);
      renderTemplatePicker();
      renderPrintPreview();
    }

    let currentGenMode = 'RANDOM';

    function updateGenCustomSimHint() {
      const hintEl = document.getElementById('gen-custom-sim-hint');
      if (!hintEl) return;
      const profId = Number(document.getElementById('gen-profile')?.value || 0);
      const prof = (currentProfiles || []).find((p) => Number(p.id) === profId);
      const defSim = Number(prof?.simultaneous_use || 1) || 1;
      hintEl.textContent = 'الافتراضي للباقة المختارة: ' + defSim + ' ' + (defSim === 1 ? 'جهاز' : 'أجهزة');
    }

    function onGenTypeChange() {
      const typeEl = document.getElementById('gen-type');
      const passEl = document.getElementById('gen-custom-password');
      const hintEl = document.getElementById('gen-custom-pass-hint');
      if (!typeEl || !passEl) return;
      const isUserPass = typeEl.value === 'USER_PASS';
      if (isUserPass) {
        passEl.disabled = false;
        passEl.required = currentGenMode === 'CUSTOM';
        passEl.placeholder = 'أدخل كلمة المرور المطلوبة';
        if (hintEl) hintEl.textContent = 'من 2 إلى 64 حرفاً بدون مسافات';
      } else {
        passEl.disabled = true;
        passEl.required = false;
        passEl.value = '';
        passEl.placeholder = 'تلقائي = نفس اسم المستخدم';
        if (hintEl) hintEl.textContent = 'عند اختيار كود موحد تكون كلمة المرور مطابقة لاسم المستخدم';
      }
    }

    function setGenMode(mode) {
      currentGenMode = mode === 'CUSTOM' ? 'CUSTOM' : 'RANDOM';
      document.querySelectorAll('#gen-mode-pills .pill-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-gen-mode') === currentGenMode);
      });
      const randBox = document.getElementById('gen-random-fields');
      const custBox = document.getElementById('gen-custom-fields');
      const qtyEl = document.getElementById('gen-qty');
      const lenEl = document.getElementById('gen-len');
      const custUserEl = document.getElementById('gen-custom-username');
      const submitBtn = document.getElementById('gen-submit-btn');

      if (currentGenMode === 'CUSTOM') {
        if (randBox) randBox.style.display = 'none';
        if (custBox) custBox.style.display = 'block';
        if (qtyEl) qtyEl.required = false;
        if (lenEl) lenEl.required = false;
        if (custUserEl) custUserEl.required = true;
        if (submitBtn) submitBtn.textContent = '✍️ إنشاء الكرت المخصص وتجهيز الطباعة';
      } else {
        if (randBox) randBox.style.display = 'grid';
        if (custBox) custBox.style.display = 'none';
        if (qtyEl) qtyEl.required = true;
        if (lenEl) lenEl.required = true;
        if (custUserEl) custUserEl.required = false;
        if (submitBtn) submitBtn.textContent = '⚡ توليد الدفعة الآن وتجهيز صفحة الطباعة A4';
      }
      onGenTypeChange();
      updateGenCustomSimHint();
    }

    function onGenProfileChange() {
      updateGenCustomSimHint();
      const profId = Number(document.getElementById('gen-profile').value);
      if (!profId) return;
      const matched = currentTemplates.find((t) => Number(t.default_profile_id) === profId);
      if (matched && Number(matched.id) !== Number(activeTemplateId)) {
        activeTemplateId = matched.id;
        renderTemplatePicker();
        renderPrintPreview();
        showToast('success', 'تم اختيار القالب المرتبط بالباقة تلقائياً: ' + matched.name);
      }
    }

    function onQuickTemplateOptionChange() {
      const tpl = currentTemplates.find((t) => Number(t.id) === Number(activeTemplateId));
      if (tpl) {
        const norm = normalizeTemplateObject(tpl);
        norm.layout.page.orientation = document.getElementById('quick-tpl-orientation').value;
        norm.layout.page.showCutMarks = document.getElementById('quick-tpl-cutmarks').checked;
        tpl.layout = norm.layout;
      }
      renderTemplatePicker();
      renderPrintPreview();
    }

    function onQuickQrUrlInput() {
      const tpl = currentTemplates.find((t) => Number(t.id) === Number(activeTemplateId));
      const val = document.getElementById('brand-url').value.trim() || DEFAULT_QR_URL_TEMPLATE;
      if (tpl) {
        const norm = normalizeTemplateObject(tpl);
        norm.layout.qrConfig.customUrlTemplate = val;
        tpl.layout = norm.layout;
      }
      saveBrandSettings();
      renderPrintPreview();
    }

    function onClassicPerPageChange() {
      const val = Number(document.getElementById('brand-perpage').value) || 40;
      const tpl = currentTemplates.find((t) => Number(t.id) === Number(activeTemplateId));
      if (tpl && tpl.mode === 'CLASSIC_CARD') {
        const norm = normalizeTemplateObject(tpl);
        if (val === 24) { norm.layout.page.cols = 3; norm.layout.page.rows = 8; }
        else if (val === 30) { norm.layout.page.cols = 3; norm.layout.page.rows = 10; }
        else { norm.layout.page.cols = 4; norm.layout.page.rows = 10; }
        tpl.layout = norm.layout;
      }
      renderTemplatePicker();
      renderPrintPreview();
    }

    async function loadBatchForPrint(batchId) {
      try {
        currentPrintableBatch = await api('/api/vouchers/batches/' + batchId + '/print');
        const b = currentPrintableBatch.batch || {};
        if (b.template_id && currentTemplates.some((t) => Number(t.id) === Number(b.template_id))) {
          activeTemplateId = Number(b.template_id);
        } else if (b.profile_id) {
          const matched = currentTemplates.find((t) => Number(t.default_profile_id) === Number(b.profile_id));
          if (matched) activeTemplateId = Number(matched.id);
        }
        switchTab('vouchers');
        renderTemplatePicker();
        renderPrintPreview();
      } catch (e) {
        showToast('error', e.message);
      }
    }

    function renderPrintPreview() {
      saveBrandSettings();
      const container = document.getElementById('print-preview-container');
      if (!currentPrintableBatch) {
        container.innerHTML = '';
        return;
      }
      const rawTpl = getActiveTemplate();
      const tpl = normalizeTemplateObject(rawTpl);
      if (tpl.mode === 'CLASSIC_CARD') {
        const showQrChk = document.getElementById('brand-qr');
        if (showQrChk) {
          const qrEl = tpl.layout.elements.find((e) => e.type === 'qr');
          if (qrEl) qrEl.visible = showQrChk.checked;
        }
      }
      const metrics = computeSheetMetrics(tpl);
      const cards = currentPrintableBatch.cards || [];
      const batch = currentPrintableBatch.batch || {};
      const pages = [];
      for (let i = 0; i < cards.length; i += metrics.perPage) {
        pages.push(cards.slice(i, i + metrics.perPage));
      }

      const cardCfg = tpl.layout.card || {};
      const borderCss = cardCfg.borderStyle === 'none'
        ? 'none'
        : ('1px ' + (cardCfg.borderStyle || 'dashed') + ' ' + (cardCfg.borderColor || '#cbd5e1'));
      const cutMarksHtml = tpl.layout.page.showCutMarks
        ? '<span class="crop-mark cm-tl"></span><span class="crop-mark cm-tr"></span><span class="crop-mark cm-bl"></span><span class="crop-mark cm-br"></span>'
        : '';

      container.innerHTML = \`
        <div class="no-print print-preview-bar">
          <strong>🖨️ معاينة الدفعة: \${escapeHtml(batch.batch_code)} (\${cards.length} كرت — \${escapeHtml(tpl.name)} — \${metrics.cols}×\${metrics.rows} \${metrics.orientation === 'landscape' ? 'عرضي' : 'طولي'})</strong>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-light btn-xs" onclick="printCurrentBatch(true)">🧪 معايرة كرت واحد</button>
            <button type="button" class="btn btn-emerald" onclick="printCurrentBatch(false)">🖨️ اطبع الورقة الآن (A4)</button>
          </div>
        </div>
      \` + pages.map((pageCards) => \`
        <div class="a4-sheet" style="width:\${metrics.pageW}mm; min-height:\${metrics.pageH}mm; padding:\${metrics.marginTop}mm \${metrics.marginRight}mm \${metrics.marginBottom}mm \${metrics.marginLeft}mm;">
          <div class="a4-grid" style="grid-template-columns:repeat(\${metrics.cols}, \${metrics.cellW.toFixed(2)}mm); column-gap:\${metrics.gapX}mm; row-gap:\${metrics.gapY}mm;">
            \${pageCards.map((c) => \`
              <div class="tpl-card-cell" style="width:\${metrics.cellW.toFixed(2)}mm; height:\${metrics.cellH.toFixed(2)}mm;">
                \${cutMarksHtml}
                <div class="tpl-card" style="width:\${metrics.cardWidthMm.toFixed(2)}mm; height:\${metrics.cardHeightMm.toFixed(2)}mm; border:\${borderCss}; border-radius:\${Number(cardCfg.borderRadiusMm || 0)}mm; background:\${escapeHtml(cardCfg.backgroundColor || '#ffffff')};">
                  \${renderSingleCardInnerHtml(c, batch, tpl, false)}
                </div>
              </div>
            \`).join('')}
          </div>
        </div>
      \`).join('');
    }

    async function printCurrentBatch(calibrationOnly) {
      if (!currentPrintableBatch || !currentPrintableBatch.cards || currentPrintableBatch.cards.length === 0) {
        showToast('error', 'لا توجد دفعة محمّلة للطباعة بعد');
        return;
      }
      const tpl = getActiveTemplate();
      const metrics = computeSheetMetrics(tpl);
      const dynStyle = document.getElementById('dynamic-print-page-style');
      if (dynStyle) {
        dynStyle.textContent = '@media print { @page { size: A4 ' + metrics.orientation + '; margin: 0; } }';
      }
      const container = document.getElementById('print-preview-container');
      const imgs = container ? Array.from(container.querySelectorAll('img')) : [];
      await Promise.all(imgs.map((img) => {
        if (img.complete && typeof img.decode === 'function') return img.decode().catch(() => {});
        return new Promise((resolve) => {
          img.onload = () => resolve();
          img.onerror = () => resolve();
        });
      }));
      if (calibrationOnly) document.body.classList.add('calibration-print-mode');
      else document.body.classList.remove('calibration-print-mode');
      const cleanup = () => {
        document.body.classList.remove('calibration-print-mode');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      window.print();
    }

    async function handleGenerateBatch(e) {
      e.preventDefault();
      try {
        const profileId = Number(document.getElementById('gen-profile').value);
        const voucherType = document.getElementById('gen-type').value;
        let payload;
        if (currentGenMode === 'CUSTOM') {
          const simRaw = document.getElementById('gen-custom-sim').value;
          payload = {
            generationMode: 'CUSTOM',
            profileId,
            voucherType,
            customUsername: document.getElementById('gen-custom-username').value.trim(),
            customPassword: voucherType === 'USER_PASS' ? document.getElementById('gen-custom-password').value.trim() : '',
            simultaneousUse: String(simRaw || '').trim() === '' ? null : Number(simRaw),
            notes: document.getElementById('gen-custom-notes').value.trim(),
            templateId: activeTemplateId || null
          };
        } else {
          payload = {
            generationMode: 'RANDOM',
            profileId,
            quantity: Number(document.getElementById('gen-qty').value),
            voucherType,
            prefix: document.getElementById('gen-prefix').value,
            codeLength: Number(document.getElementById('gen-len').value),
            charsetType: document.getElementById('gen-charset').value,
            templateId: activeTemplateId || null
          };
        }
        const res = await api('/api/vouchers/batches', { method: 'POST', body: JSON.stringify(payload) });
        if (currentGenMode === 'CUSTOM') {
          showToast('success', 'تم إنشاء الكرت المخصص (' + res.cards[0].username + ') بنجاح وإضافته إلى FreeRADIUS!');
          document.getElementById('gen-custom-username').value = '';
          document.getElementById('gen-custom-password').value = '';
          document.getElementById('gen-custom-sim').value = '';
          document.getElementById('gen-custom-notes').value = '';
        } else {
          showToast('success', 'تم توليد ' + res.quantity + ' كرت بنجاح في دفعة ' + res.batchCode + ' وإضافتها إلى radcheck!');
        }
        await refreshAll();
        await loadBatchForPrint(res.batchId);
      } catch (err) {
        showToast('error', err.message);
      }
    }

    function setStudioError(msg) {
      const banner = document.getElementById('studio-error-banner');
      if (!banner) return;
      if (!msg) {
        banner.style.display = 'none';
        banner.textContent = '';
      } else {
        banner.style.display = 'block';
        banner.textContent = '⚠️ ' + msg;
      }
    }

    // --- Visual Template Studio Functions ---
    function openTemplateStudio(templateId, isCloneMode) {
      studioPendingImageDataUrl = null;
      studioMiniSheet = false;
      studioZoom = 100;
      studioIsClonePrompt = Boolean(isCloneMode);
      setStudioError('');
      const zoomRange = document.getElementById('studio-zoom-range');
      if (zoomRange) zoomRange.value = '100';
      const zoomLbl = document.getElementById('studio-zoom-label');
      if (zoomLbl) zoomLbl.textContent = '100%';

      if (templateId) {
        const src = currentTemplates.find((t) => Number(t.id) === Number(templateId));
        studioDraft = normalizeTemplateObject(JSON.parse(JSON.stringify(src || {})));
      } else {
        studioDraft = normalizeTemplateObject({
          id: null,
          name: 'قالب صبر ماكس جديد',
          mode: 'IMAGE_OVERLAY',
          image_path: null,
          image_width: 1000,
          image_height: 425,
          layout: createClientDefaultLayout('IMAGE_OVERLAY'),
          default_profile_id: Number(document.getElementById('gen-profile')?.value) || null,
          is_default: false,
        });
      }

      const firstVis = studioDraft.layout.elements.find((e) => e.visible) || studioDraft.layout.elements[0];
      studioSelectedElId = firstVis ? firstVis.id : 'el_pin';

      document.getElementById('studio-modal-title').textContent = studioDraft.id
        ? ('🎨 تعديل القالب: ' + studioDraft.name)
        : '🎨 إنشاء قالب كرت مخصص جديد';
      document.getElementById('studio-clone-hint').style.display = studioIsClonePrompt ? 'inline-flex' : 'none';
      const saveAsNewBtn = document.getElementById('studio-save-as-new-btn');
      if (saveAsNewBtn) saveAsNewBtn.style.display = studioDraft.id ? 'inline-flex' : 'none';

      populateStudioInspector();
      switchStudioTab('general');
      renderStudioCanvas();
      document.getElementById('template-studio-modal').classList.add('open');
    }

    function closeTemplateStudio() {
      document.getElementById('template-studio-modal').classList.remove('open');
      studioDraft = null;
      studioPendingImageDataUrl = null;
    }

    async function cloneAndSwapTemplate(id) {
      try {
        const cloned = await api('/api/templates/' + id + '/duplicate', {
          method: 'POST',
          body: JSON.stringify({})
        });
        showToast('success', 'تم استنساخ القالب! قم برفع صورة الفئة الجديدة وربط الباقة.');
        await refreshAll();
        activeTemplateId = cloned.id;
        openTemplateStudio(cloned.id, true);
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function deleteTemplateById(id) {
      if (!confirm('هل تريد حذف هذا القالب نهائياً؟')) return;
      try {
        await api('/api/templates/' + id, { method: 'DELETE' });
        if (Number(activeTemplateId) === Number(id)) activeTemplateId = null;
        showToast('success', 'تم حذف القالب بنجاح');
        await refreshAll();
        renderPrintPreview();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    function switchStudioTab(tabKey) {
      studioActiveTab = tabKey;
      ['general', 'elements', 'page'].forEach((k) => {
        const btn = document.getElementById('st-tab-btn-' + k);
        const pane = document.getElementById('st-tab-' + k);
        if (btn) btn.classList.toggle('active', k === tabKey);
        if (pane) pane.style.display = k === tabKey ? 'block' : 'none';
      });
    }

    function populateStudioInspector() {
      if (!studioDraft) return;
      document.getElementById('st-name').value = studioDraft.name || '';
      document.getElementById('st-mode').value = studioDraft.mode || 'IMAGE_OVERLAY';
      const profSel = document.getElementById('st-default-profile');
      profSel.innerHTML = '<option value="">-- بدون ربط تلقائي --</option>' + (currentProfiles || []).map((p) =>
        '<option value="' + p.id + '" ' + (Number(studioDraft.default_profile_id) === Number(p.id) ? 'selected' : '') + '>' + escapeHtml(p.display_name) + ' (' + p.price + ' ر.ي)</option>'
      ).join('');
      const defWrap = document.getElementById('st-is-default-wrap');
      if (defWrap) defWrap.style.display = currentActorRole === 'SUPER_ADMIN' ? 'flex' : 'none';
      document.getElementById('st-is-default').checked = Boolean(studioDraft.is_default);
      document.getElementById('st-network-name').value = studioDraft.layout.card.networkName || '';
      document.getElementById('st-support-phone').value = studioDraft.layout.card.supportPhone || '';

      const page = studioDraft.layout.page;
      document.getElementById('st-orientation').value = page.orientation || 'portrait';
      document.getElementById('st-fit-mode').value = page.fitMode || 'ASPECT_LOCKED';
      document.getElementById('st-cols').value = page.cols || 3;
      document.getElementById('st-rows').value = page.rows || 9;
      document.getElementById('st-margin-y').value = page.marginTopMm != null ? page.marginTopMm : 6;
      document.getElementById('st-margin-x').value = page.marginLeftMm != null ? page.marginLeftMm : 6;
      document.getElementById('st-gap-x').value = page.gapXMm != null ? page.gapXMm : 2;
      document.getElementById('st-gap-y').value = page.gapYMm != null ? page.gapYMm : 2;
      document.getElementById('st-border-style').value = studioDraft.layout.card.borderStyle || 'none';
      document.getElementById('st-cut-marks').checked = Boolean(page.showCutMarks);

      renderStudioElementsList();
      renderStudioSelectedProps();
      updateStudioMetricsUI();
    }

    function onStudioModeChange(mode) {
      if (!studioDraft) return;
      studioDraft.mode = mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY';
      if (studioDraft.mode === 'CLASSIC_CARD' && studioDraft.layout.card.borderStyle === 'none') {
        studioDraft.layout.card.borderStyle = 'dashed';
        document.getElementById('st-border-style').value = 'dashed';
      }
      renderStudioCanvas();
      updateStudioMetricsUI();
    }

    function handleStudioImageSelected(ev) {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file || !studioDraft) return;
      setStudioError('');
      const extName = String(file.name || '').toLowerCase();
      const allowedExt = extName.endsWith('.png') || extName.endsWith('.jpg') || extName.endsWith('.jpeg') || extName.endsWith('.webp');
      const allowedMime = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.type) || (!file.type && allowedExt);
      if (!allowedMime) {
        const msg = 'يُسمح برفع صور PNG أو JPG أو WebP فقط';
        setStudioError(msg);
        showToast('error', msg);
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        const msg = 'حجم الصورة يتجاوز الحد المسموح (10 ميجابايت)';
        setStudioError(msg);
        showToast('error', msg);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const probe = new Image();
        probe.onload = () => {
          studioPendingImageDataUrl = dataUrl;
          studioDraft._previewImageSrc = dataUrl;
          studioDraft.mode = 'IMAGE_OVERLAY';
          studioDraft.image_width = probe.naturalWidth || 1000;
          studioDraft.image_height = probe.naturalHeight || 425;
          studioDraft.layout.page.fitMode = 'ASPECT_LOCKED';
          studioDraft.layout.card.borderStyle = 'none';
          document.getElementById('st-mode').value = 'IMAGE_OVERLAY';
          document.getElementById('st-fit-mode').value = 'ASPECT_LOCKED';
          document.getElementById('st-border-style').value = 'none';
          renderStudioCanvas();
          updateStudioMetricsUI();
          showToast('success', 'تم تحميل الصورة (' + probe.naturalWidth + '×' + probe.naturalHeight + 'px)');
        };
        probe.onerror = () => {
          const msg = 'تعذر قراءة ملف الصورة المحدد';
          setStudioError(msg);
          showToast('error', msg);
        };
        probe.src = dataUrl;
      };
      reader.readAsDataURL(file);
    }

    function clearStudioImage() {
      if (!studioDraft) return;
      studioPendingImageDataUrl = null;
      studioDraft._previewImageSrc = null;
      studioDraft.image_path = null;
      studioDraft.image_width = null;
      studioDraft.image_height = null;
      renderStudioCanvas();
      updateStudioMetricsUI();
    }

    function onStudioZoomChange(val) {
      studioZoom = Number(val) || 100;
      document.getElementById('studio-zoom-label').textContent = studioZoom + '%';
      renderStudioCanvas();
    }

    function toggleStudioMiniSheet() {
      studioMiniSheet = !studioMiniSheet;
      const btn = document.getElementById('studio-grid-toggle-btn');
      if (btn) btn.textContent = studioMiniSheet ? '✏️ العودة لتعديل الكرت' : '📄 معاينة الورقة A4';
      renderStudioCanvas();
    }

    function applyStudioGridPreset(cols, rows, orientation) {
      if (!studioDraft) return;
      studioDraft.layout.page.cols = cols;
      studioDraft.layout.page.rows = rows;
      studioDraft.layout.page.orientation = orientation;
      document.getElementById('st-cols').value = cols;
      document.getElementById('st-rows').value = rows;
      document.getElementById('st-orientation').value = orientation;
      renderStudioCanvas();
      updateStudioMetricsUI();
    }

    function updateStudioMetricsUI() {
      if (!studioDraft) return;
      const m = computeSheetMetrics(studioDraft);
      const txt = 'مقاس الكرت الفعلي: ' + m.cardWidthMm.toFixed(1) + ' × ' + m.cardHeightMm.toFixed(1) + ' mm (' + m.perPage + ' كرت/صفحة A4 ' + (m.orientation === 'landscape' ? 'عرضي' : 'طولي') + ')';
      const readout = document.getElementById('studio-card-mm-readout');
      if (readout) readout.textContent = m.cardWidthMm.toFixed(1) + '×' + m.cardHeightMm.toFixed(1) + 'mm • ' + m.perPage + '/صفحة';
      const summary = document.getElementById('st-page-summary');
      if (summary) summary.textContent = txt;
    }

    function getSampleVoucherData() {
      const selProfId = Number(studioDraft && studioDraft.default_profile_id) || Number(document.getElementById('gen-profile')?.value);
      const prof = (currentProfiles || []).find((p) => Number(p.id) === selProfId) || (currentProfiles || [])[0] || {};
      return {
        card: { username: '77482910', cleartextPassword: '77482910', serialNumber: 'B-SABR-0001' },
        batch: {
          profile_display_name: prof.display_name || 'باقة صبر ماكس',
          price: prof.price != null ? prof.price : 300,
          data_limit_mb: prof.data_limit_mb != null ? prof.data_limit_mb : 900,
          validity_days: prof.validity_days != null ? prof.validity_days : 3,
          speed_limit: prof.speed_limit || '4M/4M',
          voucher_type: 'PIN_ONLY'
        }
      };
    }

    function renderStudioCanvas() {
      if (!studioDraft) return;
      const container = document.getElementById('studio-stage-container');
      if (!container) return;
      const metrics = computeSheetMetrics(studioDraft);
      const sample = getSampleVoucherData();

      if (studioMiniSheet) {
        const previewPxW = metrics.orientation === 'landscape' ? 560 : 420;
        const scale = previewPxW / metrics.pageW;
        const previewPxH = Math.round(metrics.pageH * scale);
        const cellsHtml = Array.from({ length: Math.min(metrics.perPage, 40) }).map(() => {
          const wPx = (metrics.cardWidthMm * scale).toFixed(1);
          const hPx = (metrics.cardHeightMm * scale).toFixed(1);
          return '<div style="display:flex; align-items:center; justify-content:center; width:' + (metrics.cellW * scale).toFixed(1) + 'px; height:' + (metrics.cellH * scale).toFixed(1) + 'px;">' +
            '<div class="tpl-card" style="width:' + wPx + 'px; height:' + hPx + 'px; border:1px dashed #cbd5e1;">' +
            renderSingleCardInnerHtml(sample.card, sample.batch, studioDraft, false) +
            '</div></div>';
        }).join('');
        container.innerHTML = '<div class="mini-sheet-box" style="width:' + previewPxW + 'px; min-height:' + previewPxH + 'px; grid-template-columns:repeat(' + metrics.cols + ', 1fr); gap:' + (metrics.gapY * scale).toFixed(1) + 'px ' + (metrics.gapX * scale).toFixed(1) + 'px;">' + cellsHtml + '</div>';
        return;
      }

      const baseWidthPx = 540 * (studioZoom / 100);
      const aspect = metrics.cardWidthMm / Math.max(5, metrics.cardHeightMm);
      const stageW = Math.round(baseWidthPx);
      const stageH = Math.round(stageW / aspect);
      const cardCfg = studioDraft.layout.card || {};

      container.innerHTML = '<div class="studio-stage-box">' +
        '<div id="studio-card-stage" class="tpl-card" style="width:' + stageW + 'px; height:' + stageH + 'px; background:' + escapeHtml(cardCfg.backgroundColor || '#ffffff') + '; border:1px solid #94a3b8;">' +
        renderSingleCardInnerHtml(sample.card, sample.batch, studioDraft, true) +
        '</div></div>';
      attachStudioPointerHandlers();
    }

    function attachStudioPointerHandlers() {
      const stage = document.getElementById('studio-card-stage');
      if (!stage || !studioDraft) return;
      stage.querySelectorAll('.studio-el').forEach((node) => {
        node.addEventListener('pointerdown', (ev) => {
          ev.stopPropagation();
          const elId = node.getAttribute('data-el-id');
          studioSelectedElId = elId;
          const handle = ev.target.getAttribute('data-handle');
          const elObj = studioDraft.layout.elements.find((e) => e.id === elId);
          if (!elObj) return;

          // Update selection classes immediately without losing pointer capture
          stage.querySelectorAll('.studio-el').forEach((n) => n.classList.toggle('selected', n.getAttribute('data-el-id') === elId));
          renderStudioElementsList();
          renderStudioSelectedProps();

          const rect = stage.getBoundingClientRect();
          const startX = ev.clientX;
          const startY = ev.clientY;
          const orig = { x: Number(elObj.xPct), y: Number(elObj.yPct), w: Number(elObj.wPct), h: Number(elObj.hPct) };
          const snapV = document.getElementById('studio-snap-v');
          const snapH = document.getElementById('studio-snap-h');

          const onMove = (mv) => {
            const dxPct = ((mv.clientX - startX) / rect.width) * 100;
            const dyPct = ((mv.clientY - startY) / rect.height) * 100;
            if (!handle) {
              let nx = clampNum(orig.x + dxPct, 0, Math.max(0, 100 - orig.w));
              let ny = clampNum(orig.y + dyPct, 0, Math.max(0, 100 - orig.h));
              const centerX = nx + orig.w / 2;
              const centerY = ny + orig.h / 2;
              if (Math.abs(centerX - 50) < 0.8) {
                nx = clampNum(50 - orig.w / 2, 0, 100 - orig.w);
                if (snapV) snapV.style.display = 'block';
              } else if (snapV) snapV.style.display = 'none';
              if (Math.abs(centerY - 50) < 0.8) {
                ny = clampNum(50 - orig.h / 2, 0, 100 - orig.h);
                if (snapH) snapH.style.display = 'block';
              } else if (snapH) snapH.style.display = 'none';
              elObj.xPct = nx;
              elObj.yPct = ny;
            } else {
              let nx = orig.x, ny = orig.y, nw = orig.w, nh = orig.h;
              if (handle.includes('e')) nw = clampNum(orig.w + dxPct, 4, 100 - orig.x);
              if (handle.includes('s')) nh = clampNum(orig.h + dyPct, 4, 100 - orig.y);
              if (handle.includes('w')) {
                const maxShift = orig.w - 4;
                const shift = clampNum(dxPct, -orig.x, maxShift);
                nx = clampNum(orig.x + shift, 0, 96);
                nw = clampNum(orig.w - shift, 4, 100 - nx);
              }
              if (handle.includes('n')) {
                const maxShift = orig.h - 4;
                const shift = clampNum(dyPct, -orig.y, maxShift);
                ny = clampNum(orig.y + shift, 0, 96);
                nh = clampNum(orig.h - shift, 4, 100 - ny);
              }
              elObj.xPct = nx; elObj.yPct = ny; elObj.wPct = nw; elObj.hPct = nh;
            }
            node.style.left = elObj.xPct.toFixed(2) + '%';
            node.style.top = elObj.yPct.toFixed(2) + '%';
            node.style.width = elObj.wPct.toFixed(2) + '%';
            node.style.height = elObj.hPct.toFixed(2) + '%';
            syncSelectedElementNumericInputs();
          };

          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (snapV) snapV.style.display = 'none';
            if (snapH) snapH.style.display = 'none';
            renderStudioCanvas();
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
      });
    }

    const ELEMENT_LABELS = {
      qr: 'رمز الـ QR التلقائي',
      username: 'رقم الكرت / اسم المستخدم',
      password: 'كلمة المرور (عند الانفصال)',
      serial: 'الرقم التسلسلي (Serial)',
      profile_name: 'اسم الباقة',
      price: 'السعر',
      data_limit: 'حجم البيانات (ميجا/جيجا)',
      validity: 'الصلاحية (أيام)',
      speed_limit: 'السرعة',
      custom_text: 'نص مخصص / اسم الشبكة'
    };

    function renderStudioElementsList() {
      const box = document.getElementById('studio-elements-list');
      if (!box || !studioDraft) return;
      box.innerHTML = studioDraft.layout.elements.map((el) => {
        const isSel = el.id === studioSelectedElId;
        const safeId = escapeHtml(el.id);
        return '<div class="el-list-row ' + (isSel ? 'active' : '') + '" data-el-id="' + safeId + '" onclick="selectStudioElement(this.getAttribute(\\'data-el-id\\'))">' +
          '<label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer;" onclick="event.stopPropagation()">' +
          '<input type="checkbox" ' + (el.visible ? 'checked' : '') + ' data-el-id="' + safeId + '" onchange="toggleStudioElementVisibility(this.getAttribute(\\'data-el-id\\'), this.checked)" />' +
          '<span>' + escapeHtml(ELEMENT_LABELS[el.type] || el.type) + '</span>' +
          '</label>' +
          '<span class="mono" style="font-size:10.5px; color:#64748b;">' + Math.round(el.xPct) + '%,' + Math.round(el.yPct) + '%</span>' +
          '</div>';
      }).join('');
    }

    function selectStudioElement(elId) {
      studioSelectedElId = elId;
      renderStudioElementsList();
      renderStudioSelectedProps();
      renderStudioCanvas();
    }

    function toggleStudioElementVisibility(elId, checked) {
      if (!studioDraft) return;
      const el = studioDraft.layout.elements.find((e) => e.id === elId);
      if (!el) return;
      el.visible = checked;
      if (checked) studioSelectedElId = elId;
      renderStudioElementsList();
      renderStudioSelectedProps();
      renderStudioCanvas();
    }

    function syncSelectedElementNumericInputs() {
      if (!studioDraft) return;
      const el = studioDraft.layout.elements.find((e) => e.id === studioSelectedElId);
      if (!el) return;
      const fx = document.getElementById('sp-x'); if (fx) fx.value = Number(el.xPct).toFixed(1);
      const fy = document.getElementById('sp-y'); if (fy) fy.value = Number(el.yPct).toFixed(1);
      const fw = document.getElementById('sp-w'); if (fw) fw.value = Number(el.wPct).toFixed(1);
      const fh = document.getElementById('sp-h'); if (fh) fh.value = Number(el.hPct).toFixed(1);
    }

    function updateSelectedElProp(key, val) {
      if (!studioDraft) return;
      const el = studioDraft.layout.elements.find((e) => e.id === studioSelectedElId);
      if (!el) return;
      el[key] = val;
      renderStudioCanvas();
    }

    function renderStudioSelectedProps() {
      const box = document.getElementById('studio-selected-props');
      if (!box || !studioDraft) return;
      const el = studioDraft.layout.elements.find((e) => e.id === studioSelectedElId);
      if (!el) { box.innerHTML = ''; return; }

      const coordsHtml = \`
        <div style="font-weight:800; font-size:12.5px; color:#312e81; margin-bottom:8px;">
          خصائص: \${escapeHtml(ELEMENT_LABELS[el.type] || el.type)}
        </div>
        <div class="form-grid" style="gap:6px; grid-template-columns:repeat(4, 1fr); margin-bottom:8px;">
          <div class="field" style="margin:0;"><label>X %</label><input type="number" id="sp-x" step="0.2" value="\${Number(el.xPct).toFixed(1)}" oninput="updateSelectedElProp('xPct', clampNum(this.value,0,98))" /></div>
          <div class="field" style="margin:0;"><label>Y %</label><input type="number" id="sp-y" step="0.2" value="\${Number(el.yPct).toFixed(1)}" oninput="updateSelectedElProp('yPct', clampNum(this.value,0,98))" /></div>
          <div class="field" style="margin:0;"><label>W %</label><input type="number" id="sp-w" step="0.2" value="\${Number(el.wPct).toFixed(1)}" oninput="updateSelectedElProp('wPct', clampNum(this.value,4,100))" /></div>
          <div class="field" style="margin:0;"><label>H %</label><input type="number" id="sp-h" step="0.2" value="\${Number(el.hPct).toFixed(1)}" oninput="updateSelectedElProp('hPct', clampNum(this.value,4,100))" /></div>
        </div>
      \`;

      if (el.type === 'qr') {
        const qrCfg = studioDraft.layout.qrConfig;
        box.innerHTML = coordsHtml + \`
          <div class="field"><label>محتوى رمز الـ QR</label>
            <select onchange="studioDraft.layout.qrConfig.contentMode=this.value; renderStudioSelectedProps(); renderStudioCanvas();">
              <option value="AUTO_LOGIN_URL" \${qrCfg.contentMode === 'AUTO_LOGIN_URL' ? 'selected' : ''}>رابط دخول تلقائي (Hotspot URL)</option>
              <option value="WIFI" \${qrCfg.contentMode === 'WIFI' ? 'selected' : ''}>ربط Wi-Fi مباشر</option>
              <option value="RAW_PIN" \${qrCfg.contentMode === 'RAW_PIN' ? 'selected' : ''}>رقم الكرت فقط (Raw PIN)</option>
            </select>
          </div>
          \${qrCfg.contentMode === 'AUTO_LOGIN_URL' ? \`
            <div class="field"><label>قالب الرابط</label>
              <input type="text" dir="ltr" value="\${escapeHtml(qrCfg.customUrlTemplate || DEFAULT_QR_URL_TEMPLATE)}" oninput="studioDraft.layout.qrConfig.customUrlTemplate=this.value; renderStudioCanvas();" />
            </div>
          \` : ''}
          \${qrCfg.contentMode === 'WIFI' ? \`
            <div class="form-grid" style="gap:6px;">
              <div class="field"><label>اسم شبكة الواي فاي (SSID)</label><input type="text" value="\${escapeHtml(qrCfg.wifiSsid || '')}" oninput="studioDraft.layout.qrConfig.wifiSsid=this.value; renderStudioCanvas();" /></div>
              <div class="field"><label>التشفير</label>
                <select onchange="studioDraft.layout.qrConfig.wifiEncryption=this.value; renderStudioCanvas();">
                  <option value="nopass" \${qrCfg.wifiEncryption === 'nopass' ? 'selected' : ''}>شبكة مفتوحة (nopass)</option>
                  <option value="WPA" \${qrCfg.wifiEncryption === 'WPA' ? 'selected' : ''}>WPA/WPA2</option>
                </select>
              </div>
            </div>
          \` : ''}
          <div class="form-grid" style="gap:6px;">
            <div class="field"><label>لون النقاط</label><input type="color" value="\${escapeHtml(el.fgColor || '#0f172a')}" oninput="updateSelectedElProp('fgColor', this.value)" /></div>
            <div class="field"><label>لون الخلفية</label><input type="color" value="\${escapeHtml(el.bgColor && el.bgColor !== 'transparent' ? el.bgColor : '#ffffff')}" oninput="updateSelectedElProp('bgColor', this.value)" /></div>
            <div class="field"><label>الإطار الأبيض</label><input type="number" min="0" max="4" value="\${Number(el.qrMargin != null ? el.qrMargin : 1)}" oninput="updateSelectedElProp('qrMargin', Number(this.value))" /></div>
            <div class="field"><label>تصحيح الخطأ</label>
              <select onchange="updateSelectedElProp('ecc', this.value)">
                <option value="L" \${el.ecc === 'L' ? 'selected' : ''}>L (منخفض)</option>
                <option value="M" \${el.ecc === 'M' ? 'selected' : ''}>M (متوازن)</option>
                <option value="Q" \${el.ecc === 'Q' ? 'selected' : ''}>Q (عالي)</option>
                <option value="H" \${el.ecc === 'H' ? 'selected' : ''}>H (أقصى)</option>
              </select>
            </div>
          </div>
        \`;
        return;
      }

      box.innerHTML = coordsHtml + \`
        <div class="form-grid" style="gap:6px;">
          <div class="field"><label>حجم الخط (cqw نسبة للكرت)</label>
            <input type="number" step="0.2" min="1.5" max="20" value="\${Number(el.fontSizeCqw || 5).toFixed(1)}" oninput="updateSelectedElProp('fontSizeCqw', Number(this.value)||5)" />
          </div>
          <div class="field"><label>السماكة</label>
            <select onchange="updateSelectedElProp('fontWeight', this.value)">
              <option value="500" \${el.fontWeight === '500' ? 'selected' : ''}>عادي (500)</option>
              <option value="700" \${el.fontWeight === '700' ? 'selected' : ''}>عريض (700)</option>
              <option value="800" \${el.fontWeight === '800' ? 'selected' : ''}>سميك (800)</option>
              <option value="900" \${el.fontWeight === '900' ? 'selected' : ''}>أسمك (900)</option>
            </select>
          </div>
          <div class="field"><label>لون الخط</label><input type="color" value="\${escapeHtml(el.color || '#0b2545')}" oninput="updateSelectedElProp('color', this.value)" /></div>
          <div class="field"><label>المحاذاة</label>
            <select onchange="updateSelectedElProp('align', this.value)">
              <option value="center" \${el.align === 'center' ? 'selected' : ''}>وسط</option>
              <option value="right" \${el.align === 'right' ? 'selected' : ''}>يمين</option>
              <option value="left" \${el.align === 'left' ? 'selected' : ''}>يسار</option>
            </select>
          </div>
          <div class="field"><label>تباعد الأحرف (em)</label>
            <input type="number" step="0.01" min="0" max="0.5" value="\${Number(el.letterSpacingEm || 0)}" oninput="updateSelectedElProp('letterSpacingEm', Number(this.value)||0)" />
          </div>
          <div class="field"><label>الخط</label>
            <select onchange="updateSelectedElProp('fontFamily', this.value)">
              <option value="Cairo, Tahoma, monospace" \${String(el.fontFamily).includes('Cairo') ? 'selected' : ''}>Cairo / Tahoma</option>
              <option value="Consolas, monospace" \${String(el.fontFamily).includes('Consolas') ? 'selected' : ''}>Consolas (أرقام واضحة)</option>
              <option value="monospace" \${el.fontFamily === 'monospace' ? 'selected' : ''}>Monospace</option>
            </select>
          </div>
        </div>
        \${el.type === 'username' ? \`
          <div class="field"><label>تنسيق تجميع الرقم في الطباعة فقط</label>
            <select onchange="studioDraft.layout.card.codeGrouping=this.value; renderStudioCanvas();">
              <option value="NONE" \${studioDraft.layout.card.codeGrouping === 'NONE' ? 'selected' : ''}>متصل كما هو (77482910)</option>
              <option value="SPACE_4" \${studioDraft.layout.card.codeGrouping === 'SPACE_4' ? 'selected' : ''}>مسافات كل 4 أرقام (7748 2910)</option>
              <option value="DASH_4" \${studioDraft.layout.card.codeGrouping === 'DASH_4' ? 'selected' : ''}>شرطة كل 4 أرقام (7748-2910)</option>
            </select>
          </div>
        \` : ''}
        \${el.type === 'custom_text' ? \`
          <div class="field"><label>النص المخصص</label>
            <input type="text" value="\${escapeHtml(el.customText || '')}" oninput="updateSelectedElProp('customText', this.value)" />
          </div>
        \` : \`
          <div class="form-grid" style="gap:6px;">
            <div class="field"><label>بادئة</label><input type="text" value="\${escapeHtml(el.prefixText || '')}" oninput="updateSelectedElProp('prefixText', this.value)" /></div>
            <div class="field"><label>لاحقة</label><input type="text" value="\${escapeHtml(el.suffixText || '')}" oninput="updateSelectedElProp('suffixText', this.value)" /></div>
          </div>
        \`}
      \`;
    }

    async function saveStudioTemplate(saveAsNew) {
      if (!studioDraft) return;
      setStudioError('');
      const nameInput = document.getElementById('st-name');
      const profInput = document.getElementById('st-default-profile');
      const defInput = document.getElementById('st-is-default');
      const name = String((nameInput ? nameInput.value : studioDraft.name) || '').trim();
      studioDraft.name = name;
      if (profInput) studioDraft.default_profile_id = profInput.value ? Number(profInput.value) : null;
      if (defInput) studioDraft.is_default = Boolean(defInput.checked);

      if (!name) {
        const msg = 'يرجى إدخال اسم القالب';
        setStudioError(msg);
        showToast('error', msg);
        switchStudioTab('general');
        return;
      }
      if (studioDraft.mode === 'IMAGE_OVERLAY' && !studioPendingImageDataUrl && !studioDraft.image_path) {
        const msg = 'يرجى رفع صورة خلفية للقالب أو تغيير النوع إلى "قالب مرن بدون خلفية"';
        setStudioError(msg);
        showToast('error', msg);
        return;
      }

      const saveBtn = document.getElementById('studio-save-btn');
      const saveNewBtn = document.getElementById('studio-save-as-new-btn');
      const origSaveTxt = saveBtn ? saveBtn.textContent : '💾 حفظ القالب';
      const origNewTxt = saveNewBtn ? saveNewBtn.textContent : '📋 حفظ كقالب جديد (نسخة)';
      if (saveBtn) { saveBtn.disabled = true; if (!saveAsNew) saveBtn.textContent = '⏳ جاري الحفظ...'; }
      if (saveNewBtn) { saveNewBtn.disabled = true; if (saveAsNew) saveNewBtn.textContent = '⏳ جاري الحفظ...'; }

      try {
        const payload = {
          name: saveAsNew ? (name + ' (نسخة)') : name,
          mode: studioDraft.mode,
          layout: studioDraft.layout,
          image_width: studioDraft.image_width,
          image_height: studioDraft.image_height,
          default_profile_id: saveAsNew ? null : (studioDraft.default_profile_id || null),
          is_default: saveAsNew ? false : Boolean(studioDraft.is_default),
        };
        if (studioPendingImageDataUrl) {
          payload.imageDataUrl = studioPendingImageDataUrl;
        } else if (studioDraft.image_path) {
          payload.image_path = studioDraft.image_path;
        } else {
          payload.image_path = null;
        }

        let saved;
        if (studioDraft.id && !saveAsNew) {
          saved = await api('/api/templates/' + studioDraft.id, { method: 'PUT', body: JSON.stringify(payload) });
        } else if (studioDraft.id && saveAsNew && !studioPendingImageDataUrl) {
          saved = await api('/api/templates/' + studioDraft.id + '/duplicate', {
            method: 'POST',
            body: JSON.stringify({ name: payload.name }),
          });
        } else {
          saved = await api('/api/templates', { method: 'POST', body: JSON.stringify(payload) });
        }

        activeTemplateId = saved.id;
        closeTemplateStudio();
        await refreshAll();
        renderPrintPreview();
        showToast('success', 'تم حفظ القالب "' + saved.name + '" بنجاح!');
      } catch (err) {
        const msg = (err && err.message) ? err.message : 'فشل حفظ القالب';
        setStudioError(msg);
        showToast('error', msg);
      } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = origSaveTxt; }
        if (saveNewBtn) { saveNewBtn.disabled = false; saveNewBtn.textContent = origNewTxt; }
      }
    }

    function startEditProfile(id) {
      const p = currentProfiles.find((item) => Number(item.id) === Number(id));
      if (!p) return;
      document.getElementById('prof-edit-id').value = String(p.id);
      document.getElementById('prof-name').value = p.name || '';
      document.getElementById('prof-display').value = p.display_name || '';
      document.getElementById('prof-price').value = Number(p.price || 0);
      document.getElementById('prof-cost').value = Number(p.cost_price || 0);
      document.getElementById('prof-speed').value = p.speed_limit || '';
      document.getElementById('prof-hours').value = p.time_limit ? Number((Number(p.time_limit) / 3600).toFixed(2)) : 0;
      document.getElementById('prof-quota').value = p.data_limit_mb ? Number(p.data_limit_mb) : 0;
      document.getElementById('prof-validity').value = p.validity_days ? Number(p.validity_days) : 0;
      document.getElementById('prof-sim-use').value = Number(p.simultaneous_use || 1) || 1;
      document.getElementById('prof-form-title').textContent = '✏️ تعديل الباقة: ' + (p.display_name || p.name);
      document.getElementById('prof-submit-btn').textContent = '💾 حفظ التعديلات ومزامنة FreeRADIUS';
      document.getElementById('prof-cancel-btn').style.display = 'inline-flex';
      const formCard = document.getElementById('prof-form-card');
      if (formCard) formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function cancelEditProfile() {
      document.getElementById('prof-edit-id').value = '';
      document.getElementById('prof-name').value = '';
      document.getElementById('prof-display').value = '';
      document.getElementById('prof-price').value = '1500';
      document.getElementById('prof-cost').value = '1200';
      document.getElementById('prof-speed').value = '';
      document.getElementById('prof-hours').value = '72';
      document.getElementById('prof-quota').value = '10240';
      document.getElementById('prof-validity').value = '30';
      document.getElementById('prof-sim-use').value = '1';
      document.getElementById('prof-form-title').textContent = '➕ إضافة باقة جديدة (تزامن مع radgroupreply)';
      document.getElementById('prof-submit-btn').textContent = '💾 حفظ الباقة ومزامنة FreeRADIUS';
      document.getElementById('prof-cancel-btn').style.display = 'none';
    }

    async function handleCreateProfile(e) {
      e.preventDefault();
      try {
        const editId = document.getElementById('prof-edit-id').value.trim();
        const speedVal = document.getElementById('prof-speed').value.trim();
        const hoursRaw = document.getElementById('prof-hours').value;
        const hours = hoursRaw === '' ? 0 : Number(hoursRaw);
        const quotaRaw = document.getElementById('prof-quota').value;
        const quotaMb = quotaRaw === '' ? 0 : Number(quotaRaw);
        const validityRaw = document.getElementById('prof-validity').value;
        const validityDays = validityRaw === '' ? 0 : Number(validityRaw);
        const simUseVal = Math.max(1, Math.min(200, Math.round(Number(document.getElementById('prof-sim-use')?.value || 1) || 1)));
        const payload = {
          name: document.getElementById('prof-name').value.trim(),
          displayName: document.getElementById('prof-display').value.trim(),
          price: Number(document.getElementById('prof-price').value),
          costPrice: Number(document.getElementById('prof-cost').value),
          speedLimit: speedVal || null,
          timeLimit: hours > 0 ? Math.round(hours * 3600) : null,
          dataLimitMb: quotaMb > 0 ? Math.round(quotaMb) : null,
          validityDays: validityDays > 0 ? Math.round(validityDays) : null,
          validity_days: validityDays > 0 ? Math.round(validityDays) : null,
          simultaneousUse: simUseVal,
          portLimit: simUseVal
        };
        if (editId) {
          await api('/api/profiles/' + encodeURIComponent(editId), { method: 'PUT', body: JSON.stringify(payload) });
          showToast('success', 'تم تعديل الباقة ومزامنة FreeRADIUS بنجاح دون التأثير على الكروت المرتبطة');
        } else {
          await api('/api/profiles', { method: 'POST', body: JSON.stringify(payload) });
          showToast('success', 'تم حفظ الباقة ومزامنة خصائص الميكروتك في radgroupreply و radgroupcheck');
        }
        cancelEditProfile();
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function deleteProfile(id) {
      if (!confirm('هل أنت متأكد من حذف هذه الباقة؟ (ملاحظة: لا يمكن حذف باقة مرتبطة بكروت حالية)')) return;
      try {
        await api('/api/profiles/' + id, { method: 'DELETE' });
        if (String(document.getElementById('prof-edit-id').value) === String(id)) {
          cancelEditProfile();
        }
        showToast('success', 'تم حذف الباقة بنجاح');
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function handleCreateReseller(e) {
      e.preventDefault();
      try {
        const payload = {
          name: document.getElementById('res-name').value,
          username: document.getElementById('res-user').value,
          phone: document.getElementById('res-phone').value,
          balance: Number(document.getElementById('res-balance').value),
          credit_limit: Number(document.getElementById('res-credit').value)
        };
        await api('/api/resellers', { method: 'POST', body: JSON.stringify(payload) });
        showToast('success', 'تم إنشاء حساب الموزع الجديد بنجاح');
        document.getElementById('res-name').value = '';
        document.getElementById('res-user').value = '';
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function topupReseller(id) {
      const amount = Number(document.getElementById('topup-' + id).value) || 200;
      try {
        await api('/api/resellers/' + id + '/topup', {
          method: 'POST',
          body: JSON.stringify({ amount, description: 'شحن رصيد مباشر من الإدارة' })
        });
        showToast('success', 'تم شحن ' + amount + ' ر.ي في محفظة الموزع');
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    function loadBrandSettings() {
      try {
        const saved = JSON.parse(localStorage.getItem('radiuspro_brand') || '{}');
        if (saved.name && document.getElementById('brand-name')) document.getElementById('brand-name').value = saved.name;
        if (saved.url && document.getElementById('brand-url')) document.getElementById('brand-url').value = saved.url;
        if (saved.phone && document.getElementById('brand-phone')) document.getElementById('brand-phone').value = saved.phone;
      } catch {}
    }

    function saveBrandSettings() {
      try {
        localStorage.setItem('radiuspro_brand', JSON.stringify({
          name: document.getElementById('brand-name') ? document.getElementById('brand-name').value : '',
          url: document.getElementById('brand-url') ? document.getElementById('brand-url').value : '',
          phone: document.getElementById('brand-phone') ? document.getElementById('brand-phone').value : ''
        }));
      } catch {}
    }

    function copyMikrotikScript() {
      const box = document.getElementById('mikrotik-script-box');
      if (!box) return;
      navigator.clipboard.writeText(box.textContent || '')
        .then(() => showToast('success', 'تم نسخ أوامر MikroTik! الصقها في New Terminal داخل WinBox'))
        .catch(() => showToast('info', 'حدد النص وانسخه يدوياً'));
    }

    async function handleAddNas(e) {
      e.preventDefault();
      try {
        const payload = {
          nasname: document.getElementById('nas-ip').value.trim(),
          shortname: document.getElementById('nas-short').value.trim(),
          secret: document.getElementById('nas-secret').value.trim(),
          description: document.getElementById('nas-desc').value.trim()
        };
        await api('/api/radius/nas', { method: 'POST', body: JSON.stringify(payload) });
        showToast('success', 'تم حفظ راوتر MikroTik في جدول nas بنجاح');
        document.getElementById('nas-ip').value = '';
        document.getElementById('nas-short').value = '';
        document.getElementById('nas-desc').value = '';
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function deleteNas(id) {
      if (!confirm('هل تريد حذف هذا الراوتر من جدول nas؟')) return;
      try {
        await api('/api/radius/nas/' + id, { method: 'DELETE' });
        showToast('success', 'تم حذف الراوتر من جدول nas');
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function handleAddAp(e) {
      e.preventDefault();
      try {
        const payload = {
          match_value: document.getElementById('ap-match').value.trim(),
          ap_ip: document.getElementById('ap-ip').value.trim(),
          ap_name: document.getElementById('ap-name').value.trim()
        };
        await api('/api/radius/access-points', { method: 'POST', body: JSON.stringify(payload) });
        showToast('success', 'تم ربط المودم / الأكسس بوينت بنجاح');
        document.getElementById('ap-match').value = '';
        document.getElementById('ap-ip').value = '';
        document.getElementById('ap-name').value = '';
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function deleteAp(id) {
      if (!confirm('هل تريد حذف تعريف هذا المودم؟')) return;
      try {
        await api('/api/radius/access-points/' + id, { method: 'DELETE' });
        showToast('success', 'تم حذف تعريف المودم');
        refreshAll();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    async function refreshAll() {
      try {
        const [sys, kpis, profiles, batches, resData, insp, templates] = await Promise.all([
          api('/api/system/status'),
          api('/api/dashboard/kpis'),
          api('/api/profiles'),
          api('/api/vouchers/batches'),
          api('/api/resellers'),
          api('/api/radius/inspector'),
          api('/api/templates')
        ]);
        currentProfiles = profiles || [];
        currentTemplates = templates || [];
        if (!currentTemplates.some((t) => Number(t.id) === Number(activeTemplateId))) {
          const defTpl = currentTemplates.find((t) => t.is_default) || currentTemplates[0];
          activeTemplateId = defTpl ? defTpl.id : null;
        }
        renderTemplatePicker();

        // 0. Live Engine & FreeRADIUS Status Pill + Simulate Button visibility
        const pill = document.getElementById('system-status-pill');
        const simBtn = document.getElementById('simulate-btn');
        if (sys.engine === 'MARIADB_FREERADIUS_LIVE') {
          if (simBtn) simBtn.style.display = 'none';
          const frOk = sys.freeradiusActive === true;
          pill.style.background = frOk ? '#ecfdf5' : '#fef3c7';
          pill.style.borderColor = frOk ? '#a7f3d0' : '#fcd34d';
          pill.style.color = frOk ? '#065f46' : '#92400e';
          pill.innerHTML = \`<span>\${frOk ? '🟢' : '🟡'} FreeRADIUS (\${sys.freeradiusStatus || 'active'}) | MariaDB متصل | \${sys.nasCount || 0} راوتر NAS</span>\`;
        } else {
          if (simBtn) simBtn.style.display = 'inline-flex';
          pill.innerHTML = \`<span>🟠 وضع المعاينة المحلي (In-Memory Demo)</span>\`;
        }

        // 1. Actor selector
        currentActorRole = sys.currentActor.role || 'SUPER_ADMIN';
        const actorSelect = document.getElementById('actor-select');
        actorSelect.innerHTML = sys.availableActors.map((a) => \`
          <option value="\${a.id}" \${a.id === sys.currentActor.id ? 'selected' : ''}>
            \${a.role === 'SUPER_ADMIN' ? '👑 مدير عام: ' : '🏪 موزع: '}\${a.name}
          </option>
        \`).join('');
        document.getElementById('actor-balance').textContent = sys.currentActor.balance + ' ر.ي';
        document.getElementById('nav-cards-badge').textContent = kpis.vouchers.total;

        // 2. 5 Flexible Clickable KPI Cards (Active, Unused, Expired, Live Traffic, Monthly Revenue)
        document.getElementById('kpi-cards').innerHTML = \`
          <div class="kpi-card" onclick="switchTab('sessions')" title="اضغط للانتقال إلى صفحة المتصلون الآن">
            <div>
              <div class="kpi-label">المتصلون الآن (radacct)</div>
              <div class="kpi-val">\${kpis.activeSessions}</div>
              <div class="kpi-sub" style="color:#059669; font-weight:700;">جلسة هوت سبوت نشطة</div>
              <span class="kpi-link-hint">عرض المتصلين الآن ⬅</span>
            </div>
            <div class="kpi-icon" style="background:#ecfdf5; color:#059669;">📡</div>
          </div>

          <div class="kpi-card" onclick="switchTab('cards', 'UNUSED')" title="اضغط لعرض الكروت المتاحة غير المستخدمة">
            <div>
              <div class="kpi-label">الكروت المتاحة (غير مستخدمة)</div>
              <div class="kpi-val" style="color:#4f46e5;">\${kpis.vouchers.unused}</div>
              <div class="kpi-sub">نشط حالياً: \${kpis.vouchers.active} | الإجمالي: \${kpis.vouchers.total}</div>
              <span class="kpi-link-hint">عرض الكروت المتاحة ⬅</span>
            </div>
            <div class="kpi-icon" style="background:#eef2ff; color:#4f46e5;">🎟️</div>
          </div>

          <div class="kpi-card" onclick="switchTab('cards', 'EXPIRED')" title="اضغط لعرض الكروت المنتهية لتصفيرها أو حذفها">
            <div>
              <div class="kpi-label">الكروت المنتهية (Expired)</div>
              <div class="kpi-val" style="color:#dc2626;">\${kpis.vouchers.expired}</div>
              <div class="kpi-sub">معطل: \${kpis.vouchers.disabled} كرت</div>
              <span class="kpi-link-hint" style="color:#dc2626;">فلترة الكروت المنتهية ⬅</span>
            </div>
            <div class="kpi-icon" style="background:#fef2f2; color:#dc2626;">⌛</div>
          </div>

          <div class="kpi-card" onclick="openReportsWithPreset('today')" title="اضغط لعرض تقرير استهلاك اليوم الكامل">
            <div>
              <div class="kpi-label">إجمالي استهلاك اليوم الكامل</div>
              <div class="kpi-val" dir="ltr" style="font-size:21px;">\${formatBytes((kpis.todayDownloadBytes ?? kpis.totalDownloadBytes ?? 0) + (kpis.todayUploadBytes ?? kpis.totalUploadBytes ?? 0))}</div>
              <div class="kpi-sub" dir="ltr">↓ \${formatBytes(kpis.todayDownloadBytes ?? kpis.totalDownloadBytes ?? 0)} | ↑ \${formatBytes(kpis.todayUploadBytes ?? kpis.totalUploadBytes ?? 0)}</div>
              <div class="kpi-sub" style="color:#b45309; font-weight:700;">الحية الآن: \${formatBytes(kpis.liveTotalBytes ?? ((kpis.liveDownloadBytes || 0) + (kpis.liveUploadBytes || 0)))} • \${Number(kpis.todaySessionsCount || 0).toLocaleString('en-US')} جلسة اليوم</div>
              <span class="kpi-link-hint">تقرير الاستهلاك اليومي ⬅</span>
            </div>
            <div class="kpi-icon" style="background:#fffbeb; color:#d97706;">⚡</div>
          </div>

          <div class="kpi-card" onclick="openReportsWithPreset('today')" title="اضغط لفتح صفحة التقارير والمبيعات التفصيلية">
            <div>
              <div class="kpi-label">المبيعات الفعلية (هذا الشهر)</div>
              <div class="kpi-val" style="color:#059669;">\${Math.round(kpis.activatedSales?.monthRetailSales ?? kpis.revenue.monthly).toLocaleString('en-US')} <span style="font-size:13px;">ر.ي</span></div>
              <div class="kpi-sub">مبيعات اليوم: \${Math.round(kpis.activatedSales?.todayRetailSales ?? 0).toLocaleString('en-US')} ر.ي (\${Number(kpis.activatedSales?.todayCount ?? 0).toLocaleString('en-US')} كرت مفعّل)</div>
              <div class="kpi-sub" style="color:#475569;">إصدار الدفعات (جملة): \${Math.round(kpis.revenue.monthly).toLocaleString('en-US')} ر.ي</div>
              <span class="kpi-link-hint" style="color:#059669;">فتح صفحة التقارير والمبيعات ⬅</span>
            </div>
            <div class="kpi-icon" style="background:#ecfdf5; color:#059669;">💰</div>
          </div>
        \`;

        // 3. Chart 1: Live Traffic with Numbers above every bar
        const maxTrafficMbps = Math.max(10, ...(kpis.trafficHistory || []).map((pt) => Math.max(Number(pt.downloadMbps) || 0, Number(pt.uploadMbps) || 0)));
        const peakTrafficMbps = Math.max(0, ...(kpis.trafficHistory || []).map((pt) => Number(pt.downloadMbps) || 0));
        const trafficPeakEl = document.getElementById('traffic-peak-label');
        if (trafficPeakEl) trafficPeakEl.textContent = 'الذروة المسجلة: ' + peakTrafficMbps + ' Mbps';

        document.getElementById('traffic-chart').innerHTML = (kpis.trafficHistory || []).map((pt) => \`
          <div class="bar-col">
            <div class="bar-pair">
              <div class="bar-wrap">
                <span class="bar-num" style="color:#4338ca;">\${pt.downloadMbps}M</span>
                <div class="bar-dl" style="height:\${Math.max(4, Math.min(100, (pt.downloadMbps / maxTrafficMbps) * 100))}%"></div>
              </div>
              <div class="bar-wrap">
                <span class="bar-num" style="color:#d97706;">\${pt.uploadMbps}M</span>
                <div class="bar-ul" style="height:\${Math.max(4, Math.min(100, (pt.uploadMbps / maxTrafficMbps) * 100))}%"></div>
              </div>
            </div>
            <span class="mono" style="font-size:11px; font-weight:700; color:#475569;">\${pt.time}</span>
          </div>
        \`).join('');

        // 4. Chart 2: Peak Hours (Users Count + Total GB Consumed) with Numbers above every bar
        const peakHistory = kpis.peakHoursHistory || [];
        const maxPeakUsers = Math.max(5, ...peakHistory.map((pt) => Number(pt.users) || 0));
        const maxPeakGb = Math.max(1, ...peakHistory.map((pt) => Number(pt.totalGb) || 0));
        const bestPeak = peakHistory.reduce((best, cur) => ((cur.users || 0) > (best.users || 0) ? cur : best), { users: 0, time: '--:--' });
        const peakHourEl = document.getElementById('peak-hour-label');
        if (peakHourEl) {
          peakHourEl.textContent = bestPeak.users > 0
            ? ('ساعة الذروة: ' + bestPeak.time + ' (' + bestPeak.users + ' مشترك)')
            : 'ساعة الذروة: لا توجد جلسات مسجلة خلال 24 ساعة';
        }

        document.getElementById('peak-chart').innerHTML = peakHistory.map((pt) => \`
          <div class="bar-col">
            <div class="bar-pair">
              <div class="bar-wrap">
                <span class="bar-num" style="color:#059669;">\${pt.users}👤</span>
                <div class="bar-peak" style="height:\${Math.max(4, Math.min(100, (pt.users / maxPeakUsers) * 100))}%"></div>
              </div>
              <div class="bar-wrap">
                <span class="bar-num" style="color:#4f46e5;">\${pt.totalGb}G</span>
                <div class="bar-gb" style="height:\${Math.max(4, Math.min(100, (pt.totalGb / maxPeakGb) * 100))}%"></div>
              </div>
            </div>
            <span class="mono" style="font-size:11px; font-weight:700; color:#475569;">\${pt.time}</span>
          </div>
        \`).join('');

        // 5. Recent Batches
        document.getElementById('recent-batches-list').innerHTML = kpis.recentBatches.length === 0
          ? '<div style="padding:18px; text-align:center; color:#64748b; font-size:12px;">لا توجد دفعات مولّدة بعد — اضغط "توليد دفعة جديدة"</div>'
          : kpis.recentBatches.map((b) => \`
          <div style="padding:12px 14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div>
              <div class="mono" style="font-weight:800; color:#4338ca; font-size:12px;">\${b.batch_code}</div>
              <div style="font-weight:700; font-size:13px; margin-top:2px;">\${b.profile_display_name || '-'} (\${b.quantity} كرت)</div>
              <div style="font-size:11px; color:#64748b;">\${b.reseller_name || ''}</div>
            </div>
            <button class="btn btn-light btn-xs" onclick="loadBatchForPrint(\${b.id})">🖨️ طباعة</button>
          </div>
        \`).join('');

        // 6. Populate Profile Selectors
        const genProfileSelect = document.getElementById('gen-profile');
        const currentSelectedProf = genProfileSelect.value;
        genProfileSelect.innerHTML = profiles.length === 0
          ? '<option value="">-- أنشئ باقة (Profile) أولاً من تبويب الباقات --</option>'
          : profiles.map((p) => \`
          <option value="\${p.id}" \${String(p.id) === String(currentSelectedProf) ? 'selected' : ''}>
            \${p.display_name} (\${p.speed_limit ? p.speed_limit : 'Queues'}) - التكلفة: \${p.cost_price} ر.ي | البيع: \${p.price} ر.ي
          </option>
        \`).join('');
        updateGenCustomSimHint();

        const filterProfSelect = document.getElementById('cards-profile-filter');
        const currFilterProf = filterProfSelect.value;
        filterProfSelect.innerHTML = '<option value="ALL">جميع الباقات</option>' + profiles.map((p) => \`
          <option value="\${p.id}" \${String(p.id) === String(currFilterProf) ? 'selected' : ''}>
            \${p.display_name} (\${p.name})
          </option>
        \`).join('');

        const filterBatchSelect = document.getElementById('cards-batch-filter');
        if (filterBatchSelect) {
          const currFilterBatch = filterBatchSelect.value;
          filterBatchSelect.innerHTML = '<option value="ALL">جميع الدفعات</option>' + (batches || []).map((b) => \`
            <option value="\${b.id}" \${String(b.id) === String(currFilterBatch) ? 'selected' : ''}>
              \${b.batch_code} (\${b.quantity} كرت)
            </option>
          \`).join('');
        }

        const filterResellerSelect = document.getElementById('cards-reseller-filter');
        if (filterResellerSelect) {
          if (currentActorRole === 'SUPER_ADMIN') {
            filterResellerSelect.style.display = 'inline-block';
            const currFilterRes = filterResellerSelect.value;
            filterResellerSelect.innerHTML = '<option value="ALL">جميع الموزعين</option>' + (resData.resellers || []).map((r) => \`
              <option value="\${r.id}" \${String(r.id) === String(currFilterRes) ? 'selected' : ''}>
                \${r.username} (\${r.name})
              </option>
            \`).join('');
          } else {
            filterResellerSelect.style.display = 'none';
            filterResellerSelect.value = 'ALL';
          }
        }

        // Populate Reports tab dropdowns
        const repProfSel = document.getElementById('rep-profile');
        if (repProfSel) {
          const prevRepProf = repProfSel.value || 'ALL';
          repProfSel.innerHTML = '<option value="ALL">جميع الباقات</option>' + profiles.map((p) =>
            '<option value="' + p.id + '" ' + (String(p.id) === String(prevRepProf) ? 'selected' : '') + '>' + escapeHtml(p.display_name) + ' (' + escapeHtml(p.name) + ')</option>'
          ).join('');
        }
        const repResWrap = document.getElementById('rep-reseller-wrap');
        const repResSel = document.getElementById('rep-reseller');
        if (repResSel && repResWrap) {
          if (currentActorRole === 'SUPER_ADMIN') {
            repResWrap.style.display = 'block';
            const prevRepRes = repResSel.value || 'ALL';
            repResSel.innerHTML = '<option value="ALL">جميع الموزعين</option>' + (resData.resellers || []).map((r) =>
              '<option value="' + r.id + '" ' + (String(r.id) === String(prevRepRes) ? 'selected' : '') + '>' + escapeHtml(r.name) + ' (@' + escapeHtml(r.username) + ')</option>'
            ).join('');
          } else {
            repResWrap.style.display = 'none';
            repResSel.value = 'ALL';
          }
        }
        if (currentTab === 'reports') {
          await loadReports();
        }

        // 7. Batches Table
        document.getElementById('batches-tbody').innerHTML = batches.length === 0
          ? '<tr><td colspan="7" style="text-align:center; padding:24px; color:#64748b;">لا توجد دفعات مولّدة في قاعدة البيانات بعد</td></tr>'
          : batches.map((b) => \`
          <tr>
            <td class="mono" style="font-weight:800; color:#4338ca;">\${b.batch_code}</td>
            <td style="font-weight:700;">\${b.profile_display_name || '-'}</td>
            <td>\${b.quantity} كرت</td>
            <td>\${b.reseller_name || '-'}</td>
            <td style="font-weight:800; color:#059669;">\${b.total_cost} ر.ي</td>
            <td style="font-size:12px; color:#64748b;">\${new Date(b.created_at).toLocaleString('ar-SA')}</td>
            <td>
              <button class="btn btn-primary btn-xs" onclick="loadBatchForPrint(\${b.id})">
                🖨️ معاينة وطباعة A4
              </button>
            </td>
          </tr>
        \`).join('');

        if (!currentPrintableBatch && batches.length > 0) {
          currentPrintableBatch = await api('/api/vouchers/batches/' + batches[0].id + '/print');
          renderPrintPreview();
        }

        // 8. Profiles Tab
        document.getElementById('profiles-list').innerHTML = profiles.length === 0
          ? '<div class="card" style="text-align:center; padding:30px; color:#64748b;">لا توجد باقات حالياً في قاعدة البيانات. قم بإضافة أول باقة من النموذج الجانبي للبدء ببيع الكروت.</div>'
          : profiles.map((p) => \`
          <div class="card">
            <div class="profile-head-row">
              <div>
                <span style="font-size:17px; font-weight:800;">\${p.display_name}</span>
                <span class="tag tag-indigo mono" style="margin-right:8px;">\${p.name}</span>
                \${Number(p.cards_count) > 0 ? \`<span class="tag tag-emerald" style="margin-right:6px;">🎟️ \${p.cards_count} كرت</span>\` : ''}
                <div style="font-size:12px; color:#64748b; margin-top:4px;">
                  سعر البيع: <b>\${p.price} ر.ي</b> | تكلفة الموزع: <b>\${p.cost_price} ر.ي</b> | السرعة: <b class="\${p.speed_limit ? 'mono' : ''}">\${formatSpeedLabel(p.speed_limit)}</b>
                </div>
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0;">
                <button class="btn btn-amber btn-xs" onclick="startEditProfile(\${p.id})">✏️ تعديل</button>
                <button class="btn btn-danger btn-xs" onclick="deleteProfile(\${p.id})">🗑️ حذف</button>
              </div>
            </div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 140px), 1fr)); gap:8px; margin-bottom:12px;">
              <div style="background:#eef2ff; border:1px solid #c7d2fe; border-radius:10px; padding:8px 11px;">
                <div style="font-size:11px; color:#4338ca; font-weight:700;">📦 الكوتا الإجمالية</div>
                <div class="mono" dir="ltr" style="font-size:13px; font-weight:800; color:#1e1b4b; margin-top:2px;">\${formatQuotaMb(p.data_limit_mb)}</div>
              </div>
              <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:10px; padding:8px 11px;">
                <div style="font-size:11px; color:#065f46; font-weight:700;">⏱️ وقت الاستخدام الفعلي</div>
                <div style="font-size:13px; font-weight:800; color:#064e3b; margin-top:2px;">\${formatHoursFromSeconds(p.time_limit)}</div>
              </div>
              <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:8px 11px;">
                <div style="font-size:11px; color:#92400e; font-weight:700;">📅 الصلاحية التقويمية</div>
                <div style="font-size:13px; font-weight:800; color:#78350f; margin-top:2px;">\${formatValidityDays(p.validity_days)}</div>
              </div>
              <div style="background:#f5f3ff; border:1px solid #ddd6fe; border-radius:10px; padding:8px 11px;">
                <div style="font-size:11px; color:#5b21b6; font-weight:700;">👥 الأجهزة المتزامنة</div>
                <div style="font-size:13px; font-weight:800; color:#4c1d95; margin-top:2px;">\${Number(p.simultaneous_use || 1)} \${Number(p.simultaneous_use || 1) === 1 ? 'جهاز' : 'أجهزة'}</div>
              </div>
            </div>
            <div style="background:#f8fafc; padding:12px; border-radius:10px; border:1px solid #e2e8f0;">
              <div style="font-size:11px; font-weight:700; color:#64748b; margin-bottom:8px;">
                الخصائص المتزامنة في جدولَي radgroupreply و radgroupcheck:
              </div>
              <div class="profile-attrs" dir="ltr">
                \${(p.radgroupreply || []).map((r) => \`<span class="tag tag-indigo mono"><b>\${r.attribute}</b> \${r.op} \${r.value}</span>\`).join('')}
                \${(p.radgroupcheck || []).map((c) => \`<span class="tag tag-amber mono"><b>\${c.attribute}</b> \${c.op} \${c.value}</span>\`).join('')}
              </div>
            </div>
          </div>
        \`).join('');

        // 9. Load Sessions & Cards Directory
        await loadSessions();
        await loadCardsDirectory();

        // 10. Resellers & Transactions
        document.getElementById('resellers-list').innerHTML = resData.resellers.map((r) => \`
          <div style="padding:14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div>
              <div style="font-weight:800; font-size:15px;">
                \${r.name}
                <span class="tag tag-indigo mono">@\${r.username}</span>
                <span class="tag tag-emerald">\${r.role}</span>
              </div>
              <div style="font-size:12px; color:#475569; margin-top:4px;">
                الرصيد الحالي: <b style="color:#059669; font-size:14px;">\${r.balance} ر.ي</b> | الحد الائتماني: <b>\${r.credit_limit} ر.ي</b> | جوال: \${r.phone || '-'}
              </div>
            </div>
            \${sys.currentActor.role === 'SUPER_ADMIN' ? \`
              <div class="reseller-topup-box">
                <input type="number" id="topup-\${r.id}" value="200" style="width:90px; padding:6px 8px; border:1px solid #cbd5e1; border-radius:8px;" />
                <button class="btn btn-emerald btn-xs" onclick="topupReseller(\${r.id})">💳 شحن رصيد</button>
              </div>
            \` : ''}
          </div>
        \`).join('');

        document.getElementById('transactions-list').innerHTML = (resData.transactions || []).length === 0
          ? '<div style="padding:18px; text-align:center; color:#64748b; font-size:12px;">لا توجد حركات مالية مسجلة حتى الآن</div>'
          : resData.transactions.map((t) => \`
          <div class="tx-row">
            <div>
              <span class="tag \${t.type === 'DEPOSIT' ? 'tag-emerald' : 'tag-amber'}">\${t.type === 'DEPOSIT' ? 'إيداع' : 'خصم دفعة'}</span>
              <b style="margin-right:6px;">\${t.description}</b>
            </div>
            <div class="mono">المبلغ: <b>\${t.amount} ر.ي</b> (الرصيد بعد: \${t.balance_after} ر.ي)</div>
          </div>
        \`).join('');

        // 11. Inspector Tab & Live MikroTik RouterOS Link Script Generator
        const vpsHost = window.location.hostname || 'YOUR_VPS_IP';
        const defaultSecret = (insp.nas && insp.nas[0] && insp.nas[0].secret) ? insp.nas[0].secret : 'RadSecret2026!';
        const vpsHostEl = document.getElementById('vps-host-display');
        if (vpsHostEl) vpsHostEl.textContent = vpsHost;
        const scriptBox = document.getElementById('mikrotik-script-box');
        if (scriptBox) {
          scriptBox.textContent = [
            '# 1. ربط راوتر MikroTik بخدمة RADIUS على السيرفر:',
            '/radius add service=hotspot address=' + vpsHost + ' secret="' + defaultSecret + '" authentication-port=1812 accounting-port=1813 timeout=3s src-address=0.0.0.0',
            '',
            '# 2. تفعيل الفصل الفوري (CoA / PoD) من السيرفر عبر منفذ 3799:',
            '/radius incoming set accept=yes port=3799',
            '',
            '# 3. تفعيل استخدام RADIUS والمحاسبة اللحظية في بروفايل الهوت سبوت:',
            '/ip hotspot profile set [find] use-radius=yes radius-accounting=yes radius-interim-update=00:02:00 nas-port-type=wireless-802.11',
            '',
            '# 4. السماح بتحميل رمز QR أو روابط الدخول المباشر (اختياري):',
            '/ip hotspot walled-garden ip add dst-address=' + vpsHost + ' action=accept'
          ].join('\\n');
        }

        document.getElementById('nas-tbody').innerHTML = (insp.nas || []).length === 0
          ? '<tr><td colspan="5" style="text-align:center; padding:16px; color:#64748b;">لا توجد راوترات مضافة في جدول nas بعد</td></tr>'
          : insp.nas.map((n) => \`
          <tr>
            <td class="mono" dir="ltr" style="font-weight:800; color:#4338ca;">\${n.nasname}</td>
            <td class="mono" dir="ltr">\${n.shortname}</td>
            <td class="mono" dir="ltr" style="color:#059669;">\${n.secret}</td>
            <td>\${n.description || '-'}</td>
            <td><button class="btn btn-danger btn-xs" onclick="deleteNas(\${n.id})">🗑️</button></td>
          </tr>
        \`).join('');

        const apTbody = document.getElementById('ap-tbody');
        if (apTbody) {
          const aps = insp.accessPoints || [];
          apTbody.innerHTML = aps.length === 0
            ? '<tr><td colspan="4" style="text-align:center; padding:16px; color:#64748b;">لم يتم تعريف مودمات بعد (يعرض IP الراوتر افتراضياً)</td></tr>'
            : aps.map((ap) => \`
            <tr>
              <td class="mono" dir="ltr" style="font-weight:700;">\${ap.match_value}</td>
              <td class="mono" dir="ltr" style="color:#4338ca; font-weight:800;">\${ap.ap_ip}</td>
              <td>\${ap.ap_name}</td>
              <td><button class="btn btn-danger btn-xs" onclick="deleteAp(\${ap.id})">🗑️</button></td>
            </tr>
          \`).join('');
        }

        document.getElementById('radcheck-tbody').innerHTML = (insp.radcheckSample || []).length === 0
          ? '<tr><td colspan="4" style="text-align:center; padding:16px; color:#64748b;">جدول radcheck فارغ حالياً — قم بتوليد دفعة كروت</td></tr>'
          : insp.radcheckSample.map((r) => \`
          <tr>
            <td class="mono" style="font-weight:800; color:#4338ca;">\${r.username}</td>
            <td class="mono">\${r.attribute}</td>
            <td class="mono">\${r.op}</td>
            <td class="mono" style="color:#059669;">\${r.value}</td>
          </tr>
        \`).join('');

        document.getElementById('radusergroup-tbody').innerHTML = (insp.radusergroupSample || []).length === 0
          ? '<tr><td colspan="3" style="text-align:center; padding:16px; color:#64748b;">جدول radusergroup فارغ حالياً</td></tr>'
          : insp.radusergroupSample.map((u) => \`
          <tr>
            <td class="mono" style="font-weight:800; color:#4338ca;">\${u.username}</td>
            <td class="mono" style="color:#b45309;">\${u.groupname}</td>
            <td class="mono">\${u.priority}</td>
          </tr>
        \`).join('');

      } catch (e) {
        showToast('error', e.message);
      }
    }

    function updateReportFilterPillsUI() {
      document.querySelectorAll('#rep-preset-pills .pill-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-preset') === currentReportPreset);
      });
      document.querySelectorAll('#rep-mode-pills .pill-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-mode') === currentReportMode);
      });
    }

    function setReportPreset(preset) {
      currentReportPreset = preset || 'today';
      updateReportFilterPillsUI();
      loadReports();
    }

    function onReportCustomDateChange() {
      currentReportPreset = 'custom';
      updateReportFilterPillsUI();
      loadReports();
    }

    function setReportMode(mode) {
      currentReportMode = mode === 'batches' ? 'batches' : 'activated';
      updateReportFilterPillsUI();
      loadReports();
    }

    function fmtNum(val, decimals = 0) {
      return Number(val || 0).toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      });
    }

    function fmtYer(val) {
      return fmtNum(Math.round(Number(val || 0))) + ' ر.ي';
    }

    async function loadReports() {
      try {
        updateReportFilterPillsUI();
        const dateFromEl = document.getElementById('rep-date-from');
        const dateToEl = document.getElementById('rep-date-to');
        const profEl = document.getElementById('rep-profile');
        const resEl = document.getElementById('rep-reseller');
        const nasEl = document.getElementById('rep-nas');

        const params = new URLSearchParams();
        params.set('preset', currentReportPreset);
        if (currentReportPreset === 'custom') {
          if (dateFromEl && dateFromEl.value) params.set('dateFrom', dateFromEl.value);
          if (dateToEl && dateToEl.value) params.set('dateTo', dateToEl.value);
        }
        params.set('mode', currentReportMode);
        params.set('profileId', profEl ? profEl.value : 'ALL');
        params.set('resellerId', resEl ? resEl.value : 'ALL');
        params.set('nasIp', nasEl ? nasEl.value : 'ALL');

        const data = await api('/api/reports/summary?' + params.toString());
        lastReportData = data;

        if (dateFromEl && data.period?.dateFrom) dateFromEl.value = data.period.dateFrom;
        if (dateToEl && data.period?.dateTo) dateToEl.value = data.period.dateTo;

        if (nasEl) {
          const prevNas = nasEl.value || 'ALL';
          nasEl.innerHTML = '<option value="ALL">جميع الراوترات</option>' + (data.availableNas || []).map((n) =>
            '<option value="' + escapeHtml(n.nasname) + '" ' + (String(n.nasname) === String(prevNas) ? 'selected' : '') + '>' + escapeHtml(n.shortname || n.nasname) + ' (' + escapeHtml(n.nasname) + ')</option>'
          ).join('');
        }

        renderReports();
      } catch (err) {
        showToast('error', err.message);
      }
    }

    function renderReports() {
      const data = lastReportData;
      if (!data) return;
      const k = data.kpis || {};
      const isSuper = data.actorRole === 'SUPER_ADMIN';
      const expenses = Math.max(0, Number(document.getElementById('rep-expenses')?.value || 0));

      const printMeta = document.getElementById('rep-print-meta');
      if (printMeta) {
        printMeta.textContent = 'الفترة: ' + data.period.dateFrom + ' إلى ' + data.period.dateTo +
          ' | المصدر: ' + (data.mode === 'batches' ? 'إصدار الدفعات (الجملة)' : 'المبيعات الفعلية (تفعيل الكروت)');
      }
      const printTime = document.getElementById('rep-print-time');
      if (printTime) {
        printTime.textContent = 'تاريخ الطباعة: ' + new Date().toLocaleString('ar-SA');
      }

      const periodBadge = document.getElementById('rep-period-badge');
      if (periodBadge) {
        periodBadge.textContent = data.period.dateFrom === data.period.dateTo
          ? data.period.dateFrom
          : (data.period.dateFrom + ' ⬅ ' + data.period.dateTo + ' (' + data.period.spanDays + ' يوم)');
      }

      const growth = Number(k.salesGrowthPct || 0);
      const growthText = growth > 0
        ? ('▲ +' + growth + '% مقارنة بالفترة السابقة')
        : growth < 0
          ? ('▼ ' + growth + '% مقارنة بالفترة السابقة')
          : '● نفس مستوى الفترة السابقة';
      const growthColor = growth >= 0 ? '#059669' : '#dc2626';

      const mainProfit = isSuper ? Number(k.adminRevenue || 0) : Number(k.resellerProfit || 0);
      const netAfterExpenses = mainProfit - expenses;
      const totalExpReasons = Number(k.expiryMix?.DATA || 0) + Number(k.expiryMix?.VALIDITY || 0) + Number(k.expiryMix?.TIME || 0);
      const dataShare = totalExpReasons > 0 ? Math.round((Number(k.expiryMix?.DATA || 0) / totalExpReasons) * 100) : 0;

      // 1. 5 KPI Cards
      document.getElementById('reports-kpi-cards').innerHTML =
        '<div class="kpi-card" style="cursor:default;">' +
          '<div>' +
            '<div class="kpi-label">إجمالي المبيعات (قيمة البيع)</div>' +
            '<div class="kpi-val" style="color:#059669;">' + fmtYer(k.retailSales) + '</div>' +
            '<div class="kpi-sub" style="color:' + growthColor + '; font-weight:700;">' + growthText + '</div>' +
            '<div class="kpi-sub">السابقة: ' + fmtYer(k.prevRetailSales) + '</div>' +
          '</div>' +
          '<div class="kpi-icon" style="background:#ecfdf5; color:#059669;">💰</div>' +
        '</div>' +

        '<div class="kpi-card" style="cursor:default;">' +
          '<div>' +
            '<div class="kpi-label">' + (isSuper ? 'دخل الإدارة وصافي الربح' : 'صافي ربح الموزع') + '</div>' +
            '<div class="kpi-val" style="color:#4f46e5;">' + fmtYer(expenses > 0 ? netAfterExpenses : mainProfit) + '</div>' +
            '<div class="kpi-sub">' + (isSuper
              ? ('هامش الموزعين: ' + fmtYer(k.resellerMargin) + ' | الجملة: ' + fmtYer(k.wholesaleTotal))
              : ('تكلفة الجملة: ' + fmtYer(k.wholesaleTotal))) + '</div>' +
            (expenses > 0 ? '<div class="kpi-sub" style="color:#dc2626;">بعد خصم مصاريف: ' + fmtYer(expenses) + '</div>' : '') +
          '</div>' +
          '<div class="kpi-icon" style="background:#eef2ff; color:#4f46e5;">📈</div>' +
        '</div>' +

        '<div class="kpi-card" style="cursor:default;">' +
          '<div>' +
            '<div class="kpi-label">' + (data.mode === 'batches' ? 'الكروت المولّدة' : 'الكروت المفعّلة') + '</div>' +
            '<div class="kpi-val">' + fmtNum(k.cardsCount) + ' <span style="font-size:13px;">كرت</span></div>' +
            '<div class="kpi-sub">نشط: ' + fmtNum(k.activeCardsCount) + ' | منتهي: ' + fmtNum(k.expiredCardsCount) + '</div>' +
            '<div class="kpi-sub">متوسط الكرت: ' + fmtYer(k.avgCardPrice) + '</div>' +
          '</div>' +
          '<div class="kpi-icon" style="background:#f1f5f9; color:#0f172a;">🎟️</div>' +
        '</div>' +

        '<div class="kpi-card" style="cursor:default;">' +
          '<div>' +
            '<div class="kpi-label">إجمالي الرصيد المستهلك</div>' +
            '<div class="kpi-val" dir="ltr" style="font-size:21px; color:#b45309;">' + formatBytes(k.totalBytes) + '</div>' +
            '<div class="kpi-sub" dir="ltr">↓ ' + formatBytes(k.downloadBytes) + ' | ↑ ' + formatBytes(k.uploadBytes) + '</div>' +
            '<div class="kpi-sub">' + fmtNum(k.totalSessions) + ' جلسة • ' + formatUptime(k.totalSessionSeconds) + '</div>' +
          '</div>' +
          '<div class="kpi-icon" style="background:#fffbeb; color:#d97706;">⚡</div>' +
        '</div>' +

        '<div class="kpi-card" style="cursor:default;">' +
          '<div>' +
            '<div class="kpi-label">التحصيل النقدي وكفاءة الباقات</div>' +
            '<div class="kpi-val" style="color:#0f172a;">' + fmtYer(k.depositsTotal) + '</div>' +
            '<div class="kpi-sub">متوسط استهلاك الكرت: <b dir="ltr">' + formatBytes(k.avgBytesPerCard) + '</b></div>' +
            '<div class="kpi-sub">انتهاء بالبيانات: ' + dataShare + '% (' + fmtNum(k.expiryMix?.DATA || 0) + ' من ' + fmtNum(totalExpReasons) + ')</div>' +
          '</div>' +
          '<div class="kpi-icon" style="background:#ecfdf5; color:#059669;">🏦</div>' +
        '</div>';

      // 2. Daily Chart (last up to 14 days from byDay for clean fit)
      const allDays = data.byDay || [];
      const chartDays = allDays.slice(-14);
      const maxDaySales = Math.max(100, ...chartDays.map((d) => Number(d.retail_sales || 0)));
      const maxDayGb = Math.max(0.5, ...chartDays.map((d) => Number(d.total_bytes || 0) / 1073741824));
      const bestSalesDay = allDays.reduce((best, cur) => (Number(cur.retail_sales || 0) > Number(best.retail_sales || 0) ? cur : best), { retail_sales: 0, date: '-' });

      const chartPeakEl = document.getElementById('rep-chart-peak');
      if (chartPeakEl) {
        chartPeakEl.textContent = Number(bestSalesDay.retail_sales || 0) > 0
          ? ('أعلى يوم مبيعات: ' + bestSalesDay.date + ' (' + fmtYer(bestSalesDay.retail_sales) + ')')
          : 'لا توجد مبيعات مسجلة في هذه الفترة';
      }

      document.getElementById('rep-daily-chart').innerHTML = chartDays.length === 0
        ? '<div style="margin:auto; color:#64748b; font-size:12px;">لا توجد بيانات لعرضها</div>'
        : chartDays.map((d) => {
          const gbVal = Number(((Number(d.total_bytes || 0)) / 1073741824).toFixed(2));
          const salesH = Math.max(4, Math.min(100, (Number(d.retail_sales || 0) / maxDaySales) * 100));
          const gbH = Math.max(4, Math.min(100, (gbVal / maxDayGb) * 100));
          const shortDate = String(d.date || '').slice(5);
          return (
            '<div class="bar-col">' +
              '<div class="bar-pair">' +
                '<div class="bar-wrap">' +
                  '<span class="bar-num" style="color:#059669;">' + (d.retail_sales > 0 ? Math.round(d.retail_sales) : 0) + '</span>' +
                  '<div class="bar-peak" style="height:' + salesH + '%"></div>' +
                '</div>' +
                '<div class="bar-wrap">' +
                  '<span class="bar-num" style="color:#4338ca;">' + gbVal + 'G</span>' +
                  '<div class="bar-dl" style="height:' + gbH + '%"></div>' +
                '</div>' +
              '</div>' +
              '<span class="mono" style="font-size:10.5px; font-weight:700; color:#475569;">' + shortDate + '</span>' +
            '</div>'
          );
        }).join('');

      // 3. By Profile Table
      const byProfile = data.byProfile || [];
      const profTag = document.getElementById('rep-profiles-total-tag');
      if (profTag) profTag.textContent = byProfile.length + ' باقة';
      document.getElementById('rep-by-profile-tbody').innerHTML = byProfile.length === 0
        ? '<tr><td colspan="7" style="text-align:center; padding:20px; color:#64748b;">لا توجد كروت مطابقة في هذه الفترة</td></tr>'
        : byProfile.map((p) => {
          const profitVal = isSuper ? p.admin_revenue : Math.max(0, p.retail_sales - p.wholesale_total);
          return (
            '<tr>' +
              '<td><b>' + escapeHtml(p.profile_display_name) + '</b><div class="mono" style="font-size:10.5px; color:#64748b;">' + escapeHtml(p.profile_name) + ' • ' + fmtYer(p.unit_price) + '</div></td>' +
              '<td style="font-weight:800;">' + fmtNum(p.cards_count) + '</td>' +
              '<td><span class="tag tag-indigo">' + p.share_pct + '%</span></td>' +
              '<td style="font-weight:800; color:#059669;">' + fmtYer(p.retail_sales) + '</td>' +
              '<td style="font-weight:700; color:#4338ca;">' + fmtYer(profitVal) + '</td>' +
              '<td class="mono" dir="ltr" style="font-size:11.5px;"><b>' + formatBytes(p.total_bytes) + '</b><div style="font-size:10px; color:#64748b;">متوسط: ' + formatBytes(p.avg_bytes_per_card) + '</div></td>' +
              '<td style="font-size:11px;">📊 ' + fmtNum(p.expired_by_data) + ' | 📅 ' + fmtNum(p.expired_by_validity) + ' | ⏱️ ' + fmtNum(p.expired_by_time) + '</td>' +
            '</tr>'
          );
        }).join('');

      // 4. By Day Table
      const daysTag = document.getElementById('rep-days-count-tag');
      if (daysTag) daysTag.textContent = allDays.length + ' يوم';
      document.getElementById('rep-by-day-tbody').innerHTML = allDays.length === 0
        ? '<tr><td colspan="8" style="text-align:center; padding:20px; color:#64748b;">لا توجد أيام في النطاق المحدد</td></tr>'
        : allDays.slice().reverse().map((d) => {
          const dayProfit = isSuper ? d.admin_revenue : d.reseller_margin;
          return (
            '<tr>' +
              '<td class="mono" style="font-weight:700;">' + d.date + '</td>' +
              '<td style="font-weight:800;">' + fmtNum(d.cards_count) + '</td>' +
              '<td style="font-weight:800; color:#059669;">' + fmtYer(d.retail_sales) + '</td>' +
              '<td style="font-weight:700; color:#4338ca;">' + fmtYer(dayProfit) + '</td>' +
              '<td class="mono" dir="ltr" style="font-weight:700;">' + formatBytes(d.total_bytes) + '</td>' +
              '<td class="mono" dir="ltr" style="color:#059669;">' + formatBytes(d.download_bytes) + '</td>' +
              '<td class="mono" dir="ltr" style="color:#d97706;">' + formatBytes(d.upload_bytes) + '</td>' +
              '<td>' + fmtNum(d.sessions_count) + '</td>' +
            '</tr>'
          );
        }).join('');

      // 5. Resellers Table (Super Admin Only)
      const resCard = document.getElementById('rep-by-reseller-card');
      const resTbody = document.getElementById('rep-by-reseller-tbody');
      if (resCard && resTbody) {
        if (!isSuper) {
          resCard.style.display = 'none';
        } else {
          resCard.style.display = 'block';
          const byRes = data.byReseller || [];
          resTbody.innerHTML = byRes.length === 0
            ? '<tr><td colspan="9" style="text-align:center; padding:18px; color:#64748b;">لا توجد بيانات موزعين</td></tr>'
            : byRes.map((r) => (
              '<tr>' +
                '<td><b>' + escapeHtml(r.name) + '</b> <span class="tag tag-indigo mono">@' + escapeHtml(r.username) + '</span></td>' +
                '<td>' + fmtNum(r.generated_cards) + '</td>' +
                '<td style="font-weight:800; color:#4338ca;">' + fmtNum(r.activated_cards) + '</td>' +
                '<td>' + fmtNum(r.unused_inventory) + '</td>' +
                '<td style="font-weight:800; color:#059669;">' + fmtYer(r.retail_sales) + '</td>' +
                '<td>' + fmtYer(r.wholesale_total) + '</td>' +
                '<td style="color:#b45309; font-weight:700;">' + fmtYer(r.reseller_margin) + '</td>' +
                '<td style="color:#059669; font-weight:700;">' + fmtYer(r.deposits) + '</td>' +
                '<td class="mono" style="font-weight:800;">' + fmtYer(r.balance) + '</td>' +
              '</tr>'
            )).join('');
        }
      }

      // 6. NAS Breakdown Table
      const byNas = data.byNas || [];
      document.getElementById('rep-by-nas-tbody').innerHTML = byNas.length === 0
        ? '<tr><td colspan="6" style="text-align:center; padding:18px; color:#64748b;">لا توجد جلسات مسجلة في هذه الفترة</td></tr>'
        : byNas.map((n) => (
          '<tr>' +
            '<td><b>' + escapeHtml(n.nas_name) + '</b><div class="mono" style="font-size:10.5px; color:#64748b;">' + escapeHtml(n.nas_ip) + '</div></td>' +
            '<td>' + fmtNum(n.sessions_count) + '</td>' +
            '<td>' + fmtNum(n.unique_users) + '</td>' +
            '<td class="mono" dir="ltr" style="color:#059669;">' + formatBytes(n.download_bytes) + '</td>' +
            '<td class="mono" dir="ltr" style="color:#d97706;">' + formatBytes(n.upload_bytes) + '</td>' +
            '<td class="mono" dir="ltr" style="font-weight:800;">' + formatBytes(n.total_bytes) + '</td>' +
          '</tr>'
        )).join('');

      // 7. Recent Activated Cards Table
      const recentCards = data.recentActivatedCards || [];
      document.getElementById('rep-recent-cards-tbody').innerHTML = recentCards.length === 0
        ? '<tr><td colspan="6" style="text-align:center; padding:18px; color:#64748b;">لا توجد كروت مفعّلة في هذه الفترة</td></tr>'
        : recentCards.map((c) => (
          '<tr>' +
            '<td><button class="user-link" onclick="openUserModal(\\'' + escapeHtml(c.username) + '\\')">' + escapeHtml(c.username) + '</button></td>' +
            '<td>' + escapeHtml(c.profile_display_name) + '</td>' +
            '<td style="font-weight:700; color:#059669;">' + fmtYer(c.unit_price) + '</td>' +
            '<td class="mono" dir="ltr">' + formatBytes(c.used_total_bytes) + '</td>' +
            '<td><span class="tag ' + (c.status === 'ACTIVE' ? 'tag-emerald' : c.status === 'EXPIRED' ? 'tag-amber' : 'tag-indigo') + '">' + escapeHtml(c.status) + '</span></td>' +
            '<td style="font-size:11px; color:#64748b;">' + formatDateTime(c.first_used_at) + '</td>' +
          '</tr>'
        )).join('');
    }

    function exportReportCsv() {
      if (!lastReportData) {
        showToast('error', 'لا توجد بيانات تقرير جاهزة للتصدير');
        return;
      }
      const d = lastReportData;
      const k = d.kpis || {};
      const lines = [];
      const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';

      lines.push(['تقرير RadiusPro ISP', d.period.dateFrom + ' إلى ' + d.period.dateTo, d.mode === 'batches' ? 'إصدار الدفعات' : 'المبيعات الفعلية'].map(esc).join(','));
      lines.push(['إجمالي المبيعات (ر.ي)', k.retailSales, 'دخل الإدارة (ر.ي)', k.adminRevenue, 'هامش الموزعين (ر.ي)', k.resellerMargin, 'عدد الكروت', k.cardsCount, 'إجمالي الاستهلاك (Bytes)', k.totalBytes].map(esc).join(','));
      lines.push('');
      lines.push(['توزيع الباقات', 'العدد', 'النسبة %', 'سعر الكرت', 'المبيعات (ر.ي)', 'دخل الإدارة (ر.ي)', 'الاستهلاك (Bytes)'].map(esc).join(','));
      (d.byProfile || []).forEach((p) => {
        lines.push([p.profile_display_name, p.cards_count, p.share_pct, p.unit_price, p.retail_sales, p.admin_revenue, p.total_bytes].map(esc).join(','));
      });
      lines.push('');
      lines.push(['التاريخ', 'عدد الكروت', 'المبيعات (ر.ي)', 'دخل الإدارة (ر.ي)', 'الاستهلاك الكلي (Bytes)', 'التحميل (Bytes)', 'الرفع (Bytes)', 'الجلسات'].map(esc).join(','));
      (d.byDay || []).forEach((row) => {
        lines.push([row.date, row.cards_count, row.retail_sales, row.admin_revenue, row.total_bytes, row.download_bytes, row.upload_bytes, row.sessions_count].map(esc).join(','));
      });

      const csv = '\\uFEFF' + lines.join('\\r\\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'radiuspro-report-' + d.period.dateFrom + '_' + d.period.dateTo + '.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('success', 'تم تصدير التقرير بصيغة CSV بنجاح');
    }

    function printReport() {
      if (!lastReportData) {
        showToast('error', 'لا توجد بيانات تقرير للطباعة');
        return;
      }
      document.body.classList.add('report-print-mode');
      const cleanup = () => {
        document.body.classList.remove('report-print-mode');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      window.print();
    }

    loadBrandSettings();
    refreshAll();
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, {});
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost:4000');
  const pathname = parsedUrl.pathname;

  // Serve local offline QR encoder script
  if (pathname === '/vendor/qrcode.js' && req.method === 'GET') {
    try {
      const jsContent = fs.readFileSync(QRCODE_JS_PATH);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(jsContent);
    } catch {
      return sendJson(res, 404, { message: 'ملف qrcode.js غير موجود' });
    }
  }

  // Serve uploaded voucher template images safely
  if (pathname.startsWith('/uploads/templates/') && req.method === 'GET') {
    const rawSegment = pathname.slice('/uploads/templates/'.length);
    let decodedSegment = '';
    try {
      decodedSegment = decodeURIComponent(rawSegment);
    } catch {
      return sendJson(res, 400, { message: 'اسم ملف غير صالح' });
    }
    if (
      !decodedSegment ||
      decodedSegment.includes('/') ||
      decodedSegment.includes('\\') ||
      decodedSegment.includes('..') ||
      !/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(decodedSegment)
    ) {
      return sendJson(res, 404, { message: 'صورة القالب غير موجودة' });
    }
    const resolvedPath = path.resolve(UPLOADS_TEMPLATES_DIR, decodedSegment);
    if (!resolvedPath.startsWith(UPLOADS_TEMPLATES_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      return sendJson(res, 404, { message: 'صورة القالب غير موجودة' });
    }
    const ext = path.extname(decodedSegment).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    return fs.createReadStream(resolvedPath).pipe(res);
  }

  const actorIdHeader = Number(req.headers['x-actor-id']) || 1;

  try {
    const actor = dbStore
      ? await dbStore.getActor(actorIdHeader)
      : (store.resellers.find((r) => r.id === actorIdHeader) || store.resellers[0]);

    if (pathname === '/api/system/status' && req.method === 'GET') {
      if (dbStore) {
        const sys = await dbStore.getSystemStatus(actorIdHeader);
        return sendJson(res, 200, sys);
      }
      return sendJson(res, 200, {
        engine: 'FREERADIUS_3_LIVE_ENGINE',
        currentActor: actor,
        availableActors: store.resellers,
      });
    }

    if (pathname === '/api/dashboard/kpis' && req.method === 'GET') {
      if (dbStore) {
        const kpis = await dbStore.getDashboardKpis(actor);
        return sendJson(res, 200, kpis);
      }
      const isSuper = actor.role === 'SUPER_ADMIN';
      const ownedCards = (isSuper
        ? store.voucher_cards
        : store.voucher_cards.filter((c) => c.reseller_id === actor.id)
      ).map((c) => ({ ...c, ...store._computeLiveCardState(c) }));
      const archivedOwnedCards = isSuper
        ? store.voucher_cards_archive
        : store.voucher_cards_archive.filter((c) => c.reseller_id === actor.id);

      const ownedUsernames = new Set([
        ...ownedCards.map((c) => c.username),
        ...archivedOwnedCards.map((c) => c.username),
      ]);
      const activeSessions = isSuper
        ? store.radacct
        : store.radacct.filter((s) => ownedUsernames.has(s.username));
      const batches = isSuper
        ? store.voucher_batches
        : store.voucher_batches.filter((b) => b.reseller_id === actor.id);

      const liveUploadBytes = activeSessions.reduce((acc, s) => acc + Number(s.acctinputoctets || 0), 0);
      const liveDownloadBytes = activeSessions.reduce((acc, s) => acc + Number(s.acctoutputoctets || 0), 0);
      const liveTotalBytes = liveUploadBytes + liveDownloadBytes;

      const nowDate = new Date();
      const pad2 = (n) => String(n).padStart(2, '0');
      const todayKey = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
      const monthPrefix = todayKey.slice(0, 7);
      const toLocalDayKey = (val) => {
        if (!val) return '';
        const d = new Date(val);
        if (Number.isNaN(d.getTime())) return '';
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      };

      const allDemoSessions = [...store.radacct_history, ...store.radacct_archive];
      const todaySessions = allDemoSessions.filter((s) => {
        if (!isSuper && !ownedUsernames.has(s.username)) return false;
        if (s.acctstoptime === null) return true;
        return (
          toLocalDayKey(s.acctstarttime) === todayKey ||
          toLocalDayKey(s.acctstoptime) === todayKey ||
          toLocalDayKey(s.acctupdatetime) === todayKey
        );
      });
      const todayUploadBytes = todaySessions.reduce((acc, s) => acc + Number(s.acctinputoctets || 0), 0);
      const todayDownloadBytes = todaySessions.reduce((acc, s) => acc + Number(s.acctoutputoctets || 0), 0);
      const todayTotalBytes = todayUploadBytes + todayDownloadBytes;

      const batchById = new Map(store.voucher_batches.map((b) => [Number(b.id), b]));
      const profileById = new Map(store.profiles_meta.map((p) => [Number(p.id), p]));
      const resellerById = new Map(store.resellers.map((r) => [Number(r.id), r]));

      const liveNames = new Set(ownedCards.map((c) => c.username));
      const combinedActivated = [
        ...ownedCards.filter((c) => c.first_used_at).map((c) => {
          const b = batchById.get(Number(c.batch_id));
          const p = profileById.get(Number(c.profile_id));
          const r = resellerById.get(Number(c.reseller_id));
          return {
            first_used_at: c.first_used_at,
            unit_price: Number(b?.unit_price ?? c.price ?? p?.price ?? 0),
            unit_cost: Number(b?.unit_cost ?? p?.cost_price ?? 0),
            reseller_role: r?.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
          };
        }),
        ...archivedOwnedCards
          .filter((c) => c.first_used_at && !liveNames.has(c.username))
          .map((c) => ({
            first_used_at: c.first_used_at,
            unit_price: Number(c.unit_price || 0),
            unit_cost: Number(c.unit_cost || 0),
            reseller_role: c.reseller_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
          })),
      ];

      const activatedSales = {
        todayCount: 0,
        todayRetailSales: 0,
        todayAdminRevenue: 0,
        monthCount: 0,
        monthRetailSales: 0,
        monthAdminRevenue: 0,
      };
      for (const item of combinedActivated) {
        const dk = toLocalDayKey(item.first_used_at);
        if (!dk) continue;
        const adminRev = item.reseller_role === 'SUPER_ADMIN' ? item.unit_price : item.unit_cost;
        if (dk === todayKey) {
          activatedSales.todayCount += 1;
          activatedSales.todayRetailSales += item.unit_price;
          activatedSales.todayAdminRevenue += adminRev;
        }
        if (dk.startsWith(monthPrefix)) {
          activatedSales.monthCount += 1;
          activatedSales.monthRetailSales += item.unit_price;
          activatedSales.monthAdminRevenue += adminRev;
        }
      }

      const dailyRevenue = batches
        .filter((b) => toLocalDayKey(b.created_at) === todayKey)
        .reduce((acc, b) => acc + Number(b.total_cost || 0), 0);
      const monthlyRevenue = batches
        .filter((b) => toLocalDayKey(b.created_at).startsWith(monthPrefix))
        .reduce((acc, b) => acc + Number(b.total_cost || 0), 0);

      return sendJson(res, 200, {
        activeSessions: activeSessions.length,
        totalUploadBytes: todayUploadBytes,
        totalDownloadBytes: todayDownloadBytes,
        todayUploadBytes,
        todayDownloadBytes,
        todayTotalBytes,
        todaySessionsCount: todaySessions.length,
        liveUploadBytes,
        liveDownloadBytes,
        liveTotalBytes,
        vouchers: {
          total: ownedCards.length,
          unused: ownedCards.filter((c) => c.status === 'UNUSED').length,
          active: ownedCards.filter((c) => c.status === 'ACTIVE').length,
          expired: ownedCards.filter((c) => c.status === 'EXPIRED').length,
          disabled: ownedCards.filter((c) => c.status === 'DISABLED').length,
        },
        revenue: {
          daily: dailyRevenue,
          monthly: monthlyRevenue,
          batchesCount: batches.length,
        },
        activatedSales,
        trafficHistory: [
          { time: '10:00', downloadMbps: 38, uploadMbps: 9 },
          { time: '12:00', downloadMbps: 54, uploadMbps: 14 },
          { time: '14:00', downloadMbps: 72, uploadMbps: 19 },
          { time: '16:00', downloadMbps: 86, uploadMbps: 24 },
          { time: '18:00', downloadMbps: 105, uploadMbps: 29 },
          { time: '20:00', downloadMbps: 124, uploadMbps: 34 },
          { time: '21:00', downloadMbps: 128, uploadMbps: 36 },
          { time: '23:00', downloadMbps: 92, uploadMbps: 22 },
        ],
        peakHoursHistory: [
          { time: '10:00', users: 18, totalGb: 11 },
          { time: '12:00', users: 29, totalGb: 19 },
          { time: '14:00', users: 42, totalGb: 27 },
          { time: '16:00', users: 51, totalGb: 34 },
          { time: '18:00', users: 68, totalGb: 45 },
          { time: '20:00', users: 84, totalGb: 56 },
          { time: '21:00', users: 92, totalGb: 62 },
          { time: '23:00', users: 61, totalGb: 39 },
        ],
        recentBatches: batches.slice(0, 6),
      });
    }

    if (pathname === '/api/reports/summary' && req.method === 'GET') {
      const filters = {
        preset: parsedUrl.searchParams.get('preset') || 'today',
        dateFrom: parsedUrl.searchParams.get('dateFrom') || '',
        dateTo: parsedUrl.searchParams.get('dateTo') || '',
        mode: parsedUrl.searchParams.get('mode') || 'activated',
        profileId: parsedUrl.searchParams.get('profileId') || 'ALL',
        resellerId: parsedUrl.searchParams.get('resellerId') || 'ALL',
        nasIp: parsedUrl.searchParams.get('nasIp') || 'ALL',
      };
      if (dbStore) {
        const report = await dbStore.getReportsSummary(actor, filters);
        return sendJson(res, 200, report);
      }
      const report = store.getReportsSummary(actor, filters);
      return sendJson(res, 200, report);
    }

    // Cards Directory List with Pagination, Status, Profile, Batch, Reseller, Sort & Search filters
    if (pathname === '/api/vouchers/cards' && req.method === 'GET') {
      const filters = {
        status: parsedUrl.searchParams.get('status') || 'ALL',
        expiredReason: parsedUrl.searchParams.get('expiredReason') || 'ALL',
        profileId: parsedUrl.searchParams.get('profileId') || 'ALL',
        batchId: parsedUrl.searchParams.get('batchId') || 'ALL',
        resellerId: parsedUrl.searchParams.get('resellerId') || 'ALL',
        search: (parsedUrl.searchParams.get('search') || '').trim(),
        sort: parsedUrl.searchParams.get('sort') || 'newest',
        page: parsedUrl.searchParams.get('page') || '1',
        limit: parsedUrl.searchParams.get('limit') || '50',
        expiredOlderThanDays: parsedUrl.searchParams.get('expiredOlderThanDays') || '0',
      };

      if (dbStore) {
        const data = await dbStore.getCardsDirectory(actor, filters);
        return sendJson(res, 200, data);
      }

      const data = store.getCardsDirectory(actor, filters);
      return sendJson(res, 200, data);
    }

    // Bulk Preview (Status breakdown & active count before executing bulk action)
    if (pathname === '/api/vouchers/cards/bulk-preview' && req.method === 'POST') {
      const body = await parseBody(req);
      if (dbStore) {
        const preview = await dbStore.previewBulkCardAction(actor, body);
        return sendJson(res, 200, preview);
      }
      const preview = store.previewBulkCardAction(actor, body);
      return sendJson(res, 200, preview);
    }

    // Bulk Action (delete, disable, enable, reset, disconnect)
    if (pathname === '/api/vouchers/cards/bulk-action' && req.method === 'POST') {
      const body = await parseBody(req);
      if (dbStore) {
        const result = await dbStore.executeBulkCardAction(actor, body);
        return sendJson(res, 200, result);
      }
      const result = store.executeBulkCardAction(actor, body);
      return sendJson(res, 200, result);
    }

    // Bulk Export Selected / Filtered Cards for CSV
    if (pathname === '/api/vouchers/cards/export' && req.method === 'POST') {
      const body = await parseBody(req);
      if (dbStore) {
        const exported = await dbStore.exportCards(actor, body);
        return sendJson(res, 200, exported);
      }
      const exported = store.exportCards(actor, body);
      return sendJson(res, 200, exported);
    }

    // Single Card Action (disconnect, disable, enable, reset, delete)
    const cardActionMatch = pathname.match(/^\/api\/vouchers\/cards\/([^/]+)\/action$/);
    if (cardActionMatch && req.method === 'POST') {
      const username = decodeURIComponent(cardActionMatch[1]);
      const body = await parseBody(req);
      if (dbStore) {
        const result = await dbStore.executeCardAction(username, body.action, body.resetMode);
        return sendJson(res, 200, result);
      }
      const result = store.executeCardAction(username, body.action, body.resetMode);
      return sendJson(res, 200, result);
    }

    // Single Card Full Details (GET & PUT)
    const cardDetailMatch = pathname.match(/^\/api\/vouchers\/cards\/([^/]+)$/);
    if (cardDetailMatch && req.method === 'GET') {
      const username = decodeURIComponent(cardDetailMatch[1]);
      if (dbStore) {
        const details = await dbStore.getCardDetails(username);
        return sendJson(res, 200, details);
      }
      return sendJson(res, 200, store.getCardDetails(username));
    }
    if (cardDetailMatch && req.method === 'PUT') {
      const username = decodeURIComponent(cardDetailMatch[1]);
      const body = await parseBody(req);
      if (dbStore) {
        const updated = await dbStore.updateCardDetails(username, body);
        return sendJson(res, 200, updated);
      }
      return sendJson(res, 200, store.updateCardDetails(username, body));
    }

    if (pathname === '/api/vouchers/batches' && req.method === 'GET') {
      if (dbStore) {
        const batches = await dbStore.getBatches(actor);
        return sendJson(res, 200, batches);
      }
      const batches =
        actor.role === 'SUPER_ADMIN'
          ? store.voucher_batches
          : store.voucher_batches.filter((b) => b.reseller_id === actor.id);
      return sendJson(res, 200, batches);
    }

    if (pathname === '/api/vouchers/batches' && req.method === 'POST') {
      const body = await parseBody(req);
      if (dbStore) {
        const result = await dbStore.generateBatch(body, actor);
        return sendJson(res, 201, result);
      }
      const result = store.generateBatch(body, actor);
      return sendJson(res, 201, result);
    }

    const printMatch = pathname.match(/^\/api\/vouchers\/batches\/(\d+)\/print$/);
    if (printMatch && req.method === 'GET') {
      const batchId = Number(printMatch[1]);
      if (dbStore) {
        const printable = await dbStore.getBatchForPrint(batchId, actor);
        return sendJson(res, 200, printable);
      }
      const batch = store.voucher_batches.find((b) => b.id === batchId);
      if (!batch) return sendJson(res, 404, { message: 'الدفعة غير موجودة' });
      if (actor.role !== 'SUPER_ADMIN' && batch.reseller_id !== actor.id) {
        return sendJson(res, 403, { message: 'غير مصرح لك بعرض أو طباعة هذه الدفعة' });
      }
      const cards = store.voucher_cards
        .filter((c) => c.batch_id === batchId)
        .map((c) => ({
          username: c.username,
          cleartextPassword: c.cleartext_password,
          serialNumber: c.serial_number,
          status: c.status,
        }));
      return sendJson(res, 200, { batch, cards });
    }

    if (pathname === '/api/profiles' && req.method === 'GET') {
      if (dbStore) {
        const profiles = await dbStore.getProfiles();
        return sendJson(res, 200, profiles);
      }
      const enriched = store.profiles_meta.map((p) => ({
        ...p,
        cards_count: store.voucher_cards.filter((c) => c.profile_id === p.id).length,
        radgroupreply: store.radgroupreply.filter((r) => r.groupname === p.name),
        radgroupcheck: store.radgroupcheck.filter((c) => c.groupname === p.name),
      }));
      return sendJson(res, 200, enriched);
    }

    if (pathname === '/api/profiles' && req.method === 'POST') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'إدارة الباقات متاحة للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const created = await dbStore.createProfile(body);
        return sendJson(res, 201, created);
      }
      const created = store.createProfile(body);
      return sendJson(res, 201, created);
    }

    const profByIdMatch = pathname.match(/^\/api\/profiles\/(\d+)$/);
    if (profByIdMatch && req.method === 'PUT') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'تعديل الباقات متاح للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const updated = await dbStore.updateProfile(Number(profByIdMatch[1]), body);
        return sendJson(res, 200, updated);
      }
      const updated = store.updateProfile(Number(profByIdMatch[1]), body);
      return sendJson(res, 200, updated);
    }

    if (profByIdMatch && req.method === 'DELETE') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'حذف الباقات متاح للمدير العام فقط' });
      }
      if (dbStore) {
        const result = await dbStore.deleteProfile(Number(profByIdMatch[1]));
        return sendJson(res, 200, result);
      }
      store.deleteProfile(Number(profByIdMatch[1]));
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/sessions/active' && req.method === 'GET') {
      const search = String(parsedUrl.searchParams.get('search') || '').trim().toLowerCase();
      if (dbStore) {
        const data = await dbStore.getActiveSessions(actor, search);
        return sendJson(res, 200, data);
      }
      let sessions = store.radacct;
      if (actor.role !== 'SUPER_ADMIN') {
        const ownedUsernames = new Set(
          store.voucher_cards
            .filter((c) => c.reseller_id === actor.id)
            .map((c) => c.username)
        );
        sessions = sessions.filter((s) => ownedUsernames.has(s.username));
      }
      if (search) {
        sessions = sessions.filter(
          (s) =>
            s.username.toLowerCase().includes(search) ||
            s.framedipaddress.toLowerCase().includes(search) ||
            s.callingstationid.toLowerCase().includes(search) ||
            (s.modem_ip && s.modem_ip.toLowerCase().includes(search)) ||
            (s.modem_name && s.modem_name.toLowerCase().includes(search))
        );
      }
      const enriched = sessions.map((s) => {
        const c = store.voucher_cards.find((vc) => vc.username === s.username);
        return {
          ...s,
          card_status: c ? c.status : 'ACTIVE',
        };
      });
      return sendJson(res, 200, { count: enriched.length, sessions: enriched });
    }

    if (pathname === '/api/sessions/simulate' && req.method === 'POST') {
      if (dbStore) {
        return sendJson(res, 400, { message: 'النظام متصل بقاعدة البيانات الحية، لا يمكن إدراج جلسات وهمية' });
      }
      const unusedCard = store.voucher_cards.find((c) => c.status === 'UNUSED');
      const modem = MODEM_AP_LIST[randomInt(0, MODEM_AP_LIST.length)];
      const username = unusedCard ? unusedCard.username : `77${Math.floor(100000 + Math.random() * 900000)}`;
      const mac = `A4:83:E7:${Math.floor(10 + Math.random() * 89)}:${Math.floor(10 + Math.random() * 89)}:C1`;
      const ip = `10.1.234.${Math.floor(50 + Math.random() * 190)}`;

      if (unusedCard) {
        unusedCard.status = 'ACTIVE';
        unusedCard.first_used_at = new Date().toISOString();
        unusedCard.expires_at = new Date(Date.now() + (unusedCard.validity_days || 3) * 86400000).toISOString();
        unusedCard.bound_mac = mac;
        unusedCard.last_ip = ip;
        unusedCard.last_mac = mac;
        unusedCard.modem_ip = modem.ip;
        unusedCard.modem_name = modem.name;
      }

      const newSession = {
        radacctid: Date.now(),
        acctsessionid: `80b${Math.floor(10000 + Math.random() * 90000)}`,
        acctuniqueid: `u_${Date.now()}`,
        username,
        nasipaddress: Math.random() > 0.5 ? '10.10.0.1' : '10.10.0.2',
        modem_ip: modem.ip,
        modem_name: modem.name,
        nasportid: modem.name,
        acctstarttime: new Date().toISOString(),
        acctstoptime: null,
        acctupdatetime: new Date().toISOString(),
        acctsessiontime: 45,
        acctinputoctets: 4 * 1024 * 1024,
        acctoutputoctets: 28 * 1024 * 1024,
        calledstationid: modem.name,
        callingstationid: mac,
        framedipaddress: ip,
      };
      store.radacct.unshift(newSession);
      store.radacct_history.push(newSession);
      return sendJson(res, 201, newSession);
    }

    if (pathname === '/api/resellers' && req.method === 'GET') {
      if (dbStore) {
        const data = await dbStore.getResellers(actor);
        return sendJson(res, 200, data);
      }
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 200, {
          resellers: store.resellers.filter((r) => r.id === actor.id),
          transactions: store.reseller_transactions.filter((t) => t.reseller_id === actor.id),
        });
      }
      return sendJson(res, 200, {
        resellers: store.resellers,
        transactions: store.reseller_transactions.slice(0, 30),
      });
    }

    if (pathname === '/api/resellers' && req.method === 'POST') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'إضافة الموزعين متاحة للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const created = await dbStore.createReseller(body);
        return sendJson(res, 201, created);
      }
      const newReseller = {
        id: store.resellers.length + 1,
        name: body.name,
        username: body.username,
        role: 'RESELLER',
        phone: body.phone || '',
        balance: Number(body.balance || 0),
        credit_limit: Number(body.credit_limit || 0),
        is_active: 1,
        created_at: new Date().toISOString(),
      };
      store.resellers.push(newReseller);
      return sendJson(res, 201, newReseller);
    }

    const topupMatch = pathname.match(/^\/api\/resellers\/(\d+)\/topup$/);
    if (topupMatch && req.method === 'POST') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'شحن الرصيد متاح للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const updated = await dbStore.topupReseller(Number(topupMatch[1]), body);
        return sendJson(res, 200, updated);
      }
      const reseller = store.resellers.find((r) => r.id === Number(topupMatch[1]));
      if (!reseller) return sendJson(res, 404, { message: 'الموزع غير موجود' });
      const amount = Number(body.amount || 0);
      const before = reseller.balance;
      reseller.balance = Number((before + amount).toFixed(2));
      store.reseller_transactions.unshift({
        id: Date.now(),
        reseller_id: reseller.id,
        reseller_name: reseller.name,
        batch_id: null,
        type: 'DEPOSIT',
        amount,
        balance_before: before,
        balance_after: reseller.balance,
        description: body.description || 'إيداع رصيد مباشر من الإدارة',
        created_at: new Date().toISOString(),
      });
      return sendJson(res, 200, reseller);
    }

    // NAS Routers CRUD
    if (pathname === '/api/radius/nas' && req.method === 'POST') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'إدارة الراوترات متاحة للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const created = await dbStore.addNas(body);
        return sendJson(res, 201, created);
      }
      const item = {
        id: Date.now(),
        nasname: body.nasname,
        shortname: body.shortname || body.nasname,
        secret: body.secret,
        description: body.description || 'MikroTik Hotspot Router',
      };
      store.nas.push(item);
      return sendJson(res, 201, item);
    }

    const delNasMatch = pathname.match(/^\/api\/radius\/nas\/(\d+)$/);
    if (delNasMatch && req.method === 'DELETE') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'حذف الراوترات متاح للمدير العام فقط' });
      }
      const id = Number(delNasMatch[1]);
      if (dbStore) {
        return sendJson(res, 200, await dbStore.deleteNas(id));
      }
      store.nas = store.nas.filter((n) => n.id !== id);
      return sendJson(res, 200, { success: true });
    }

    // Access Points / Modems CRUD
    if (pathname === '/api/radius/access-points' && req.method === 'POST') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'إدارة المودمات متاحة للمدير العام فقط' });
      }
      const body = await parseBody(req);
      if (dbStore) {
        const created = await dbStore.addAccessPoint(body);
        return sendJson(res, 201, created);
      }
      if (!store.accessPoints) store.accessPoints = [];
      const item = {
        id: Date.now(),
        match_value: body.match_value,
        ap_ip: body.ap_ip,
        ap_name: body.ap_name || body.match_value,
      };
      store.accessPoints.push(item);
      return sendJson(res, 201, item);
    }

    const delApMatch = pathname.match(/^\/api\/radius\/access-points\/(\d+)$/);
    if (delApMatch && req.method === 'DELETE') {
      if (actor.role !== 'SUPER_ADMIN') {
        return sendJson(res, 403, { message: 'حذف المودمات متاح للمدير العام فقط' });
      }
      const id = Number(delApMatch[1]);
      if (dbStore) {
        return sendJson(res, 200, await dbStore.deleteAccessPoint(id));
      }
      store.accessPoints = (store.accessPoints || []).filter((a) => a.id !== id);
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/templates' && req.method === 'GET') {
      const list = dbStore ? await dbStore.getTemplates(actor) : store.getTemplates(actor);
      return sendJson(res, 200, list);
    }

    if (pathname === '/api/templates' && req.method === 'POST') {
      const body = await parseBody(req, 15 * 1024 * 1024);
      let savedImagePath = body.image_path || null;
      if (body.imageDataUrl) {
        savedImagePath = saveTemplateImageDataUrl(body.imageDataUrl);
      }
      try {
        const payload = { ...body, image_path: savedImagePath };
        const created = dbStore
          ? await dbStore.createTemplate(payload, actor)
          : store.createTemplate(payload, actor);
        return sendJson(res, 201, created);
      } catch (err) {
        if (body.imageDataUrl && savedImagePath) deleteTemplateImageFile(savedImagePath);
        throw err;
      }
    }

    const tplDupMatch = pathname.match(/^\/api\/templates\/(\d+)\/duplicate$/);
    if (tplDupMatch && req.method === 'POST') {
      const id = Number(tplDupMatch[1]);
      const body = await parseBody(req, 15 * 1024 * 1024);
      const source = dbStore ? await dbStore.getTemplateById(id, actor) : store.getTemplateById(id, actor);
      let nextImagePath;
      let createdNewFile = false;
      if (body.imageDataUrl) {
        nextImagePath = saveTemplateImageDataUrl(body.imageDataUrl);
        createdNewFile = true;
      } else if (source.image_path) {
        nextImagePath = copyTemplateImageFile(source.image_path);
        createdNewFile = Boolean(nextImagePath);
      }
      try {
        const dupOptions = {
          name: body.name,
          image_path: nextImagePath !== undefined ? nextImagePath : source.image_path,
          image_width: body.image_width !== undefined ? body.image_width : source.image_width,
          image_height: body.image_height !== undefined ? body.image_height : source.image_height,
        };
        const cloned = dbStore
          ? await dbStore.duplicateTemplate(id, dupOptions, actor)
          : store.duplicateTemplate(id, dupOptions, actor);
        return sendJson(res, 201, cloned);
      } catch (err) {
        if (createdNewFile && nextImagePath) deleteTemplateImageFile(nextImagePath);
        throw err;
      }
    }

    const tplByIdMatch = pathname.match(/^\/api\/templates\/(\d+)$/);
    if (tplByIdMatch && req.method === 'PUT') {
      const id = Number(tplByIdMatch[1]);
      const body = await parseBody(req, 15 * 1024 * 1024);
      let newImagePath;
      if (body.imageDataUrl) {
        newImagePath = saveTemplateImageDataUrl(body.imageDataUrl);
      }
      try {
        const payload = newImagePath !== undefined ? { ...body, image_path: newImagePath } : body;
        const result = dbStore
          ? await dbStore.updateTemplate(id, payload, actor)
          : store.updateTemplate(id, payload, actor);
        if (result.previousImagePath) deleteTemplateImageFile(result.previousImagePath);
        return sendJson(res, 200, result.template);
      } catch (err) {
        if (newImagePath) deleteTemplateImageFile(newImagePath);
        throw err;
      }
    }

    if (tplByIdMatch && req.method === 'DELETE') {
      const id = Number(tplByIdMatch[1]);
      const result = dbStore ? await dbStore.deleteTemplate(id, actor) : store.deleteTemplate(id, actor);
      if (result.deletedImagePath) deleteTemplateImageFile(result.deletedImagePath);
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/radius/inspector' && req.method === 'GET') {
      if (dbStore) {
        const data = await dbStore.getRadiusInspector();
        return sendJson(res, 200, data);
      }
      return sendJson(res, 200, {
        nas: store.nas,
        accessPoints: store.accessPoints || [],
        radcheckSample: store.radcheck.slice(-25).reverse(),
        radusergroupSample: store.radusergroup.slice(-25).reverse(),
        radgroupreply: store.radgroupreply,
        radgroupcheck: store.radgroupcheck,
      });
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(DASHBOARD_HTML);
  } catch (err) {
    console.error('[API ERROR]', req.method, pathname, err?.message || err);
    const status = err.statusCode || 400;
    if (status === 413 && !res.headersSent) {
      res.writeHead(413, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Connection': 'close',
      });
      res.end(JSON.stringify({ message: err.message || 'حجم البيانات المرسلة يتجاوز الحد المسموح به' }), () => {
        req.destroy();
      });
      return;
    }
    return sendJson(res, status, { message: err.message || 'خطأ في الخادم' });
  }
});

const PORT = Number(process.env.PORT) || 4000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 RadiusPro Full-Stack Server v2 is LIVE at: http://localhost:${PORT}`);
});
