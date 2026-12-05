import mysql from 'mysql2/promise';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { hashPassword } from './security.mjs';

const CHARSETS = {
  NUMERIC: '0123456789',
  ALPHANUMERIC_UPPER: '23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
  ALPHANUMERIC_MIXED: '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ',
};

const CHUNK_SIZE = 500;
const BULK_ACTION_CHUNK_SIZE = 300;
const ALLOWED_PAGE_SIZES = [20, 50, 100, 250, 500, 1000];
const ALLOWED_BULK_ACTIONS = new Set(['delete', 'disable', 'enable', 'reset', 'disconnect']);

function normalizePageSize(rawLimit) {
  const n = Number(rawLimit);
  return ALLOWED_PAGE_SIZES.includes(n) ? n : 50;
}

function chunkItems(items, size = BULK_ACTION_CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function runWithConcurrency(items, concurrency, worker) {
  let idx = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const workers = Array.from({ length: limit }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(workers);
}

function randomCode(len, alphabet) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[randomInt(0, alphabet.length)];
  }
  return out;
}

export const DEFAULT_QR_URL_TEMPLATE = 'http://10.0.0.1/login.html?username={{username}}&password={{password}}';

export function resolveReportDateRange(filters = {}, now = new Date()) {
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const parseYmd = (str) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const presetRaw = String(filters.preset || 'today').toLowerCase();
  const validPresets = new Set(['today', 'yesterday', 'last7', 'this_month', 'last_month', 'custom']);
  let preset = validPresets.has(presetRaw) ? presetRaw : 'today';

  let fromDate;
  let toDate;

  if (preset === 'custom') {
    const parsedFrom = parseYmd(filters.dateFrom);
    const parsedTo = parseYmd(filters.dateTo);
    if (parsedFrom && parsedTo) {
      fromDate = parsedFrom <= parsedTo ? parsedFrom : parsedTo;
      toDate = parsedFrom <= parsedTo ? parsedTo : parsedFrom;
    } else if (parsedFrom) {
      fromDate = parsedFrom;
      toDate = parsedFrom;
    } else if (parsedTo) {
      fromDate = parsedTo;
      toDate = parsedTo;
    } else {
      preset = 'today';
      fromDate = today;
      toDate = today;
    }
  } else if (preset === 'yesterday') {
    fromDate = new Date(today.getTime() - 86400000);
    toDate = fromDate;
  } else if (preset === 'last7') {
    fromDate = new Date(today.getTime() - 6 * 86400000);
    toDate = today;
  } else if (preset === 'this_month') {
    fromDate = new Date(today.getFullYear(), today.getMonth(), 1);
    toDate = today;
  } else if (preset === 'last_month') {
    fromDate = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    toDate = new Date(today.getFullYear(), today.getMonth(), 0);
  } else {
    fromDate = today;
    toDate = today;
  }

  const spanDays = Math.max(1, Math.round((toDate.getTime() - fromDate.getTime()) / 86400000) + 1);
  const prevToDate = new Date(fromDate.getTime() - 86400000);
  const prevFromDate = new Date(prevToDate.getTime() - (spanDays - 1) * 86400000);

  const dateFrom = fmt(fromDate);
  const dateTo = fmt(toDate);
  const prevDateFrom = fmt(prevFromDate);
  const prevDateTo = fmt(prevToDate);
  const todayStr = fmt(today);
  const includesToday = dateFrom <= todayStr && todayStr <= dateTo;

  return {
    preset,
    dateFrom,
    dateTo,
    startSql: `${dateFrom} 00:00:00`,
    endSql: `${dateTo} 23:59:59`,
    prevDateFrom,
    prevDateTo,
    prevStartSql: `${prevDateFrom} 00:00:00`,
    prevEndSql: `${prevDateTo} 23:59:59`,
    spanDays,
    includesToday,
    todayStr,
  };
}

export function createDefaultTemplateLayout(mode = 'IMAGE_OVERLAY') {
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
      fitMode: isClassic ? 'FILL_GRID' : 'ASPECT_LOCKED',
    },
    card: {
      networkName: 'شبكة صبر ماكس',
      supportPhone: '770034372',
      backgroundColor: '#ffffff',
      borderRadiusMm: 1.5,
      borderColor: '#cbd5e1',
      borderStyle: isClassic ? 'dashed' : 'none',
      codeGrouping: 'NONE',
    },
    qrConfig: {
      contentMode: 'AUTO_LOGIN_URL',
      customUrlTemplate: DEFAULT_QR_URL_TEMPLATE,
      wifiSsid: '',
      wifiEncryption: 'nopass',
      wifiPassword: '',
    },
    elements: [
      {
        id: 'el_qr',
        type: 'qr',
        visible: true,
        xPct: isClassic ? 67 : 24.5,
        yPct: isClassic ? 24 : 27,
        wPct: isClassic ? 28 : 18.5,
        hPct: isClassic ? 52 : 45,
        fgColor: '#0f172a',
        bgColor: '#ffffff',
        qrMargin: 1,
        ecc: 'M',
      },
      {
        id: 'el_pin',
        type: 'username',
        visible: true,
        xPct: isClassic ? 4 : 47,
        yPct: isClassic ? 40 : 50,
        wPct: isClassic ? 60 : 33,
        hPct: isClassic ? 26 : 18,
        fontFamily: 'Cairo, Tahoma, monospace',
        fontSizeCqw: isClassic ? 6.8 : 4.5,
        fontWeight: '800',
        color: '#0b2545',
        bgColor: isClassic ? '#f1f5f9' : 'transparent',
        align: 'center',
        direction: 'ltr',
        letterSpacingEm: 0.04,
        prefixText: '',
        suffixText: '',
      },
      {
        id: 'el_pass',
        type: 'password',
        visible: false,
        xPct: isClassic ? 4 : 47,
        yPct: isClassic ? 64 : 69,
        wPct: isClassic ? 60 : 29,
        hPct: isClassic ? 16 : 12,
        fontFamily: 'monospace',
        fontSizeCqw: 4.2,
        fontWeight: '700',
        color: '#334155',
        bgColor: 'transparent',
        align: 'center',
        direction: 'ltr',
        letterSpacingEm: 0.04,
        prefixText: 'كلمة المرور: ',
        suffixText: '',
      },
      {
        id: 'el_serial',
        type: 'serial',
        visible: isClassic,
        xPct: isClassic ? 4 : 70,
        yPct: isClassic ? 84 : 86,
        wPct: isClassic ? 46 : 24,
        hPct: isClassic ? 12 : 10,
        fontFamily: 'monospace',
        fontSizeCqw: isClassic ? 3.2 : 2.8,
        fontWeight: '600',
        color: '#64748b',
        bgColor: 'transparent',
        align: isClassic ? 'left' : 'right',
        direction: 'ltr',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: '',
      },
      {
        id: 'el_profile',
        type: 'profile_name',
        visible: isClassic,
        xPct: 4,
        yPct: 22,
        wPct: 60,
        hPct: 16,
        fontFamily: 'Cairo, Tahoma, sans-serif',
        fontSizeCqw: 4.0,
        fontWeight: '700',
        color: '#475569',
        bgColor: 'transparent',
        align: 'right',
        direction: 'rtl',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: '',
      },
      {
        id: 'el_price',
        type: 'price',
        visible: isClassic,
        xPct: 4,
        yPct: 4,
        wPct: 24,
        hPct: 15,
        fontFamily: 'Cairo, Tahoma, sans-serif',
        fontSizeCqw: 4.0,
        fontWeight: '800',
        color: '#ffffff',
        bgColor: '#0f172a',
        align: 'center',
        direction: 'rtl',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: ' ر.ي',
      },
      {
        id: 'el_data',
        type: 'data_limit',
        visible: false,
        xPct: 4,
        yPct: 48,
        wPct: 22,
        hPct: 14,
        fontFamily: 'Cairo, Tahoma, sans-serif',
        fontSizeCqw: 4.2,
        fontWeight: '800',
        color: '#0f172a',
        bgColor: 'transparent',
        align: 'center',
        direction: 'rtl',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: '',
      },
      {
        id: 'el_validity',
        type: 'validity',
        visible: false,
        xPct: 4,
        yPct: 68,
        wPct: 22,
        hPct: 14,
        fontFamily: 'Cairo, Tahoma, sans-serif',
        fontSizeCqw: 3.8,
        fontWeight: '700',
        color: '#334155',
        bgColor: 'transparent',
        align: 'center',
        direction: 'rtl',
        letterSpacingEm: 0,
        prefixText: 'الصلاحية: ',
        suffixText: '',
      },
      {
        id: 'el_speed',
        type: 'speed_limit',
        visible: false,
        xPct: 30,
        yPct: 78,
        wPct: 30,
        hPct: 12,
        fontFamily: 'monospace',
        fontSizeCqw: 3.4,
        fontWeight: '700',
        color: '#4338ca',
        bgColor: 'transparent',
        align: 'center',
        direction: 'ltr',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: '',
      },
      {
        id: 'el_custom',
        type: 'custom_text',
        visible: isClassic,
        xPct: isClassic ? 30 : 4,
        yPct: isClassic ? 4 : 84,
        wPct: isClassic ? 66 : 40,
        hPct: isClassic ? 15 : 12,
        fontFamily: 'Cairo, Tahoma, sans-serif',
        fontSizeCqw: isClassic ? 4.3 : 3.4,
        fontWeight: '800',
        color: '#0f172a',
        bgColor: 'transparent',
        align: isClassic ? 'right' : 'center',
        direction: 'rtl',
        letterSpacingEm: 0,
        prefixText: '',
        suffixText: '',
        customText: isClassic ? '{{networkName}}' : 'دعم فني: 770034372',
      },
    ],
  };
}

function makeError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function computeLiveStatusFromRow(row, nowMs = Date.now()) {
  const totalTime = Number(row.total_time || 0);
  const totalUp = Number(row.total_up || 0);
  const totalDown = Number(row.total_down || 0);
  const totalBytes = totalUp + totalDown;
  const firstUsedAt = row.first_used_at || row.first_session_start || null;
  const validityDays = Number(row.validity_days || 0);

  let expiresAt = row.expires_at || null;
  if (!expiresAt && firstUsedAt && validityDays > 0) {
    const d = new Date(firstUsedAt);
    if (!Number.isNaN(d.getTime())) {
      expiresAt = new Date(d.getTime() + validityDays * 86400000).toISOString();
    }
  }

  const timeLimit = Number(row.time_limit || 0);
  const dataLimitMb = Number(row.data_limit_mb || 0);
  const dataLimitBytes = dataLimitMb > 0 ? dataLimitMb * 1048576 : 0;
  const rawStatus = String(row.raw_status ?? row.status ?? 'UNUSED').toUpperCase();

  const isDisabled = rawStatus === 'DISABLED' || Boolean(Number(row.has_reject));
  const expiredByTime = timeLimit > 0 && totalTime >= timeLimit;
  let expiredByValidity = false;
  if (expiresAt) {
    const expTs = new Date(expiresAt).getTime();
    if (!Number.isNaN(expTs) && expTs <= nowMs) {
      expiredByValidity = true;
    }
  }
  const expiredByData = dataLimitBytes > 0 && totalBytes >= dataLimitBytes;
  const isExpired = expiredByTime || expiredByValidity || expiredByData || rawStatus === 'EXPIRED';
  const isActive =
    Number(row.open_sessions || 0) > 0 ||
    Number(row.session_count || 0) > 0 ||
    Boolean(firstUsedAt) ||
    rawStatus === 'ACTIVE';

  const status = isDisabled ? 'DISABLED' : isExpired ? 'EXPIRED' : isActive ? 'ACTIVE' : 'UNUSED';

  let primaryExpiredReason = null;
  if (status === 'EXPIRED') {
    const expTs = expiresAt ? new Date(expiresAt).getTime() : NaN;
    const lastStopTs = row.last_session_stop ? new Date(row.last_session_stop).getTime() : NaN;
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

  return {
    status,
    is_online: Number(row.open_sessions || 0) > 0,
    first_used_at: firstUsedAt,
    expires_at: expiresAt,
    used_uptime_seconds: totalTime,
    used_upload_bytes: totalUp,
    used_download_bytes: totalDown,
    used_total_bytes: totalBytes,
    expired_by_time: expiredByTime,
    expired_by_validity: expiredByValidity,
    expired_by_data: expiredByData,
    primary_expired_reason: primaryExpiredReason,
  };
}

export class MariaDBRadiusStore {
  constructor(config = {}) {
    this.pool = mysql.createPool({
      host: config.host || process.env.DB_HOST || '127.0.0.1',
      port: Number(config.port || process.env.DB_PORT || 3306),
      user: config.user || process.env.DB_USER || 'radius',
      password: config.password || process.env.DB_PASSWORD || 'RadPass2026!',
      database: config.database || process.env.DB_NAME || 'radius',
      waitForConnections: true,
      connectionLimit: 20,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      decimalNumbers: true,
    });
  }

  async testConnection() {
    const conn = await this.pool.getConnection();
    await conn.ping();
    conn.release();
    await this.ensureInitialSetup();
    return true;
  }

  /**
   * Ensures auxiliary columns/tables and a default SUPER_ADMIN exist on fresh MariaDB installs.
   */
  async ensureInitialSetup() {
    try {
      await this.pool.query(
        `ALTER TABLE voucher_cards ADD COLUMN IF NOT EXISTS notes VARCHAR(255) DEFAULT NULL`
      );
    } catch {
      // Older MySQL without IF NOT EXISTS; ignore if column already exists
    }

    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS access_points (
          id INT UNSIGNED NOT NULL AUTO_INCREMENT,
          nas_ip VARCHAR(128) DEFAULT NULL,
          match_type ENUM('CALLED_STATION_ID', 'NAS_PORT_ID') NOT NULL DEFAULT 'CALLED_STATION_ID',
          match_value VARCHAR(128) NOT NULL,
          ap_ip VARCHAR(64) NOT NULL,
          ap_name VARCHAR(120) NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uk_ap_match (nas_ip, match_type, match_value)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    } catch {
      // Ignore if insufficient DDL privileges
    }

    try {
      await this.pool.query(`CREATE TABLE IF NOT EXISTS radacct_archive LIKE radacct`);
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS voucher_templates (
          id INT UNSIGNED NOT NULL AUTO_INCREMENT,
          name VARCHAR(120) NOT NULL,
          mode ENUM('IMAGE_OVERLAY', 'CLASSIC_CARD') NOT NULL DEFAULT 'IMAGE_OVERLAY',
          image_path VARCHAR(255) DEFAULT NULL,
          image_width INT UNSIGNED DEFAULT NULL,
          image_height INT UNSIGNED DEFAULT NULL,
          layout_json LONGTEXT NOT NULL,
          default_profile_id INT UNSIGNED DEFAULT NULL,
          reseller_id INT UNSIGNED DEFAULT NULL,
          is_default TINYINT(1) NOT NULL DEFAULT 0,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_templates_profile (default_profile_id),
          KEY idx_templates_reseller (reseller_id),
          CONSTRAINT fk_tpl_profile FOREIGN KEY (default_profile_id) REFERENCES profiles_meta (id) ON DELETE SET NULL ON UPDATE CASCADE,
          CONSTRAINT fk_tpl_reseller FOREIGN KEY (reseller_id) REFERENCES resellers (id) ON DELETE CASCADE ON UPDATE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    } catch {
      // Ignore if insufficient DDL privileges
    }

    try {
      await this.pool.query(
        `ALTER TABLE voucher_batches ADD COLUMN IF NOT EXISTS template_id INT UNSIGNED DEFAULT NULL AFTER notes`
      );
    } catch {
      // Ignore if insufficient DDL privileges or older MySQL
    }

    try {
      await this.pool.query(
        `ALTER TABLE voucher_batches ADD COLUMN IF NOT EXISTS unit_price DECIMAL(10, 2) DEFAULT NULL AFTER unit_cost`
      );
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(
        `ALTER TABLE voucher_batches ADD COLUMN IF NOT EXISTS total_price DECIMAL(12, 2) DEFAULT NULL AFTER total_cost`
      );
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(
        `UPDATE voucher_batches vb
         JOIN profiles_meta pm ON pm.id = vb.profile_id
         SET vb.unit_price = pm.price,
             vb.total_price = ROUND(pm.price * vb.quantity, 2)
         WHERE vb.unit_price IS NULL`
      );
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS voucher_cards_archive (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          original_card_id BIGINT UNSIGNED DEFAULT NULL,
          batch_id BIGINT UNSIGNED DEFAULT NULL,
          batch_code VARCHAR(40) DEFAULT NULL,
          reseller_id INT UNSIGNED NOT NULL,
          reseller_role ENUM('SUPER_ADMIN', 'RESELLER') NOT NULL DEFAULT 'RESELLER',
          profile_id INT UNSIGNED NOT NULL,
          profile_name VARCHAR(64) DEFAULT NULL,
          profile_display_name VARCHAR(120) DEFAULT NULL,
          username VARCHAR(64) NOT NULL,
          serial_number VARCHAR(32) DEFAULT NULL,
          unit_price DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
          unit_cost DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
          final_status VARCHAR(24) NOT NULL DEFAULT 'EXPIRED',
          primary_expired_reason VARCHAR(24) DEFAULT NULL,
          first_used_at DATETIME DEFAULT NULL,
          expires_at DATETIME DEFAULT NULL,
          used_uptime_seconds BIGINT UNSIGNED NOT NULL DEFAULT 0,
          used_upload_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
          used_download_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
          card_created_at DATETIME DEFAULT NULL,
          archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_vca_first_used (first_used_at),
          KEY idx_vca_reseller_first_used (reseller_id, first_used_at),
          KEY idx_vca_profile_first_used (profile_id, first_used_at),
          KEY idx_vca_username (username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(`CREATE INDEX IF NOT EXISTS idx_radacct_stoptime ON radacct (acctstoptime)`);
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(`CREATE INDEX IF NOT EXISTS idx_radacct_updatetime ON radacct (acctupdatetime)`);
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(
        `ALTER TABLE voucher_cards ADD COLUMN IF NOT EXISTS simultaneous_use INT UNSIGNED DEFAULT NULL COMMENT 'NULL = inherit profile simultaneous_use; >= 1 = per-card override'`
      );
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(
        `UPDATE radgroupreply
         SET op = '='
         WHERE attribute IN ('Port-Limit', 'Mikrotik-Rate-Limit')
           AND op = ':='
           AND groupname NOT LIKE '__sim_use_%'`
      );
    } catch {
      // Ignore
    }

    try {
      await this.pool.query(
        `INSERT INTO radgroupreply (groupname, attribute, op, value)
         SELECT pm.name, 'Fall-Through', '=', 'Yes'
         FROM profiles_meta pm
         WHERE pm.is_active = 1
           AND NOT EXISTS (
             SELECT 1 FROM radgroupreply rgr
             WHERE rgr.groupname = pm.name AND rgr.attribute = 'Fall-Through'
           )`
      );
    } catch {
      // Ignore
    }

    const [resellers] = await this.pool.query('SELECT id FROM resellers LIMIT 1');
    if (resellers.length === 0) {
      const defaultPass = hashPassword(process.env.ADMIN_DEFAULT_PASSWORD || 'admin123');
      await this.pool.query(
        `INSERT INTO resellers (name, username, password_hash, role, phone, balance, credit_limit, is_active)
         VALUES (?, ?, ?, 'SUPER_ADMIN', '', 50000.00, 100000.00, 1)`,
        ['المدير العام للنظام (admin)', 'admin', defaultPass]
      );
    }

    try {
      const [existingTemplates] = await this.pool.query('SELECT id FROM voucher_templates LIMIT 1');
      if (existingTemplates.length === 0) {
        const defaultLayout = createDefaultTemplateLayout('CLASSIC_CARD');
        await this.pool.query(
          `INSERT INTO voucher_templates
            (name, mode, image_path, image_width, image_height, layout_json, default_profile_id, reseller_id, is_default)
           VALUES (?, 'CLASSIC_CARD', NULL, NULL, NULL, ?, NULL, NULL, 1)`,
          ['القالب الافتراضي المرن (بدون خلفية)', JSON.stringify(defaultLayout)]
        );
      }
    } catch {
      // Ignore if table unavailable
    }
  }

  async getActor(actorId = 1) {
    const [rows] = await this.pool.query(
      'SELECT id, name, username, role, phone, balance, credit_limit, is_active FROM resellers WHERE is_active = 1'
    );
    return rows.find((r) => r.id === Number(actorId)) || rows[0] || {
      id: 1,
      name: 'المدير العام (admin)',
      username: 'admin',
      role: 'SUPER_ADMIN',
      balance: 0,
      credit_limit: 0,
    };
  }

  checkFreeRadiusService() {
    return new Promise((resolve) => {
      const child = spawn('systemctl', ['is-active', 'freeradius']);
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', (code) => {
        resolve({ active: code === 0 && out.trim() === 'active', statusText: out.trim() || 'unknown' });
      });
      child.on('error', () => resolve({ active: null, statusText: 'unknown' }));
    });
  }

  // --- System Status & Resellers ---
  async getSystemStatus(actorId = 1) {
    const [resellers] = await this.pool.query(
      'SELECT id, name, username, role, phone, balance, credit_limit, is_active, created_at FROM resellers WHERE is_active = 1 ORDER BY id ASC'
    );
    const currentActor = resellers.find((r) => r.id === Number(actorId)) || resellers[0];
    const [nasRows] = await this.pool.query('SELECT COUNT(*) AS cnt FROM nas');
    const frStatus = await this.checkFreeRadiusService();

    return {
      engine: 'MARIADB_FREERADIUS_LIVE',
      dbConnected: true,
      freeradiusActive: frStatus.active,
      freeradiusStatus: frStatus.statusText,
      nasCount: Number(nasRows[0]?.cnt || 0),
      currentActor,
      availableActors: resellers,
    };
  }

  // --- Dashboard KPIs & Single-Pass Live Status Engine ---
  _buildBaseCardsWhereClause(actor, filters = {}, { usernames = null } = {}) {
    const isSuper = actor.role === 'SUPER_ADMIN';
    const conditions = [];
    const params = [];

    if (!isSuper) {
      conditions.push('vc.reseller_id = ?');
      params.push(actor.id);
    } else if (filters.resellerId && filters.resellerId !== 'ALL') {
      const rId = Number(filters.resellerId);
      if (Number.isFinite(rId) && rId > 0) {
        conditions.push('vc.reseller_id = ?');
        params.push(rId);
      }
    }

    if (filters.profileId && filters.profileId !== 'ALL') {
      const pId = Number(filters.profileId);
      if (Number.isFinite(pId) && pId > 0) {
        conditions.push('vc.profile_id = ?');
        params.push(pId);
      }
    }

    if (filters.batchId && filters.batchId !== 'ALL') {
      const bId = Number(filters.batchId);
      if (Number.isFinite(bId) && bId > 0) {
        conditions.push('vc.batch_id = ?');
        params.push(bId);
      }
    }

    if (Array.isArray(usernames) && usernames.length > 0) {
      conditions.push('vc.username IN (?)');
      params.push(usernames);
    }

    const search = String(filters.search || '').trim();
    if (search) {
      const term = `%${search}%`;
      conditions.push(
        `(vc.username LIKE ? OR vc.serial_number LIKE ? OR EXISTS (SELECT 1 FROM radacct ra_s WHERE ra_s.username = vc.username AND (ra_s.framedipaddress LIKE ? OR ra_s.callingstationid LIKE ?)))`
      );
      params.push(term, term, term, term);
    }

    return {
      whereClause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
      params,
    };
  }

  async _fetchLiveCardSnapshots(actor, filters = {}, { usernames = null } = {}) {
    const baseFilter = this._buildBaseCardsWhereClause(actor, filters, { usernames });
    const [rows] = await this.pool.query(
      `SELECT vc.id,
              vc.username,
              vc.status AS raw_status,
              vc.first_used_at,
              vc.expires_at,
              vc.created_at,
              pm.time_limit,
              pm.data_limit_mb,
              pm.validity_days,
              COALESCE(agg.session_count, 0) AS session_count,
              COALESCE(agg.open_sessions, 0) AS open_sessions,
              agg.first_session_start,
              agg.last_session_stop,
              COALESCE(agg.total_time, 0) AS total_time,
              COALESCE(agg.total_up, 0) AS total_up,
              COALESCE(agg.total_down, 0) AS total_down,
              (CASE WHEN rc_dis.username IS NOT NULL THEN 1 ELSE 0 END) AS has_reject
       FROM voucher_cards vc
       LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
       LEFT JOIN (
         SELECT username,
                COUNT(*) AS session_count,
                SUM(CASE WHEN acctstoptime IS NULL THEN 1 ELSE 0 END) AS open_sessions,
                MIN(acctstarttime) AS first_session_start,
                MAX(COALESCE(acctstoptime, acctupdatetime, acctstarttime)) AS last_session_stop,
                COALESCE(SUM(acctsessiontime), 0) AS total_time,
                COALESCE(SUM(acctinputoctets), 0) AS total_up,
                COALESCE(SUM(acctoutputoctets), 0) AS total_down
         FROM radacct
         GROUP BY username
       ) agg ON agg.username = vc.username
       LEFT JOIN (
         SELECT DISTINCT username
         FROM radcheck
         WHERE attribute = 'Auth-Type' AND value = 'Reject'
       ) rc_dis ON rc_dis.username = vc.username
       ${baseFilter.whereClause}`,
      baseFilter.params
    );

    const nowMs = Date.now();
    return rows.map((row) => ({
      id: Number(row.id),
      username: row.username,
      created_at: row.created_at,
      ...computeLiveStatusFromRow(row, nowMs),
    }));
  }

  _applyLiveStatusFilters(evaluatedRows, filters = {}, nowMs = Date.now()) {
    let list = evaluatedRows;

    if (filters.status && filters.status !== 'ALL') {
      const wantedStatus = String(filters.status).toUpperCase();
      list = list.filter((c) => c.status === wantedStatus);
    }

    const expReason = String(filters.expiredReason || 'ALL').toUpperCase();
    if (filters.status === 'EXPIRED' || expReason !== 'ALL') {
      if (['TIME', 'VALIDITY', 'DATA', 'OTHER'].includes(expReason)) {
        list = list.filter((c) => c.status === 'EXPIRED' && c.primary_expired_reason === expReason);
      }
    }

    const olderDays = Number(filters.expiredOlderThanDays);
    if (Number.isFinite(olderDays) && olderDays > 0) {
      const cutoffMs = nowMs - Math.floor(olderDays) * 86400000;
      list = list.filter((c) => {
        if (c.status !== 'EXPIRED') return false;
        const ref = c.expires_at || c.first_used_at || c.created_at;
        const ts = ref ? new Date(ref).getTime() : 0;
        return ts > 0 && ts <= cutoffMs;
      });
    }

    return list;
  }

  async getDashboardKpis(actor) {
    const isSuper = actor.role === 'SUPER_ADMIN';
    const params = isSuper ? [] : [actor.id];

    const [activeRows] = await this.pool.query(
      `SELECT COUNT(*) AS activeSessions,
              COALESCE(SUM(ra.acctinputoctets), 0) AS totalUpload,
              COALESCE(SUM(ra.acctoutputoctets), 0) AS totalDownload
       FROM radacct ra
       ${isSuper ? 'INNER JOIN voucher_cards vc ON vc.username = ra.username' : 'INNER JOIN voucher_cards vc ON vc.username = ra.username AND vc.reseller_id = ?'}
       WHERE ra.acctstoptime IS NULL`,
      params
    );

    const liveUploadBytes = Number(activeRows[0]?.totalUpload || 0);
    const liveDownloadBytes = Number(activeRows[0]?.totalDownload || 0);
    const liveTotalBytes = liveUploadBytes + liveDownloadBytes;

    // Full-day consumption (live + closed + reset/archived sessions, preserving deleted cards)
    const todayWhereReseller = isSuper
      ? ''
      : `AND (
           EXISTS (SELECT 1 FROM voucher_cards vc WHERE vc.username = ra.username AND vc.reseller_id = ?)
           OR EXISTS (SELECT 1 FROM voucher_cards_archive vca WHERE vca.username = ra.username AND vca.reseller_id = ?)
         )`;
    const todayParams = isSuper ? [] : [actor.id, actor.id];

    let todayRow = { todayUpload: liveUploadBytes, todayDownload: liveDownloadBytes, todaySessionsCount: Number(activeRows[0]?.activeSessions || 0) };
    try {
      const [todayRows] = await this.pool.query(
        `SELECT COALESCE(SUM(ra.acctinputoctets), 0) AS todayUpload,
                COALESCE(SUM(ra.acctoutputoctets), 0) AS todayDownload,
                COUNT(*) AS todaySessionsCount
         FROM (
           SELECT username, acctstarttime, acctstoptime, acctupdatetime, acctinputoctets, acctoutputoctets
           FROM radacct
           UNION ALL
           SELECT username, acctstarttime, acctstoptime, acctupdatetime, acctinputoctets, acctoutputoctets
           FROM radacct_archive
         ) ra
         WHERE (ra.acctstarttime >= CURDATE() OR ra.acctstoptime >= CURDATE() OR ra.acctupdatetime >= CURDATE() OR ra.acctstoptime IS NULL)
         ${todayWhereReseller}`,
        todayParams
      );
      if (todayRows[0]) todayRow = todayRows[0];
    } catch {
      try {
        const [todayFallback] = await this.pool.query(
          `SELECT COALESCE(SUM(ra.acctinputoctets), 0) AS todayUpload,
                  COALESCE(SUM(ra.acctoutputoctets), 0) AS todayDownload,
                  COUNT(*) AS todaySessionsCount
           FROM radacct ra
           WHERE (ra.acctstarttime >= CURDATE() OR ra.acctstoptime >= CURDATE() OR ra.acctupdatetime >= CURDATE() OR ra.acctstoptime IS NULL)
           ${isSuper ? '' : 'AND EXISTS (SELECT 1 FROM voucher_cards vc WHERE vc.username = ra.username AND vc.reseller_id = ?)'}`,
          params
        );
        if (todayFallback[0]) todayRow = todayFallback[0];
      } catch {
        // Keep live totals fallback
      }
    }

    const todayUploadBytes = Number(todayRow.todayUpload || 0);
    const todayDownloadBytes = Number(todayRow.todayDownload || 0);
    const todayTotalBytes = todayUploadBytes + todayDownloadBytes;
    const todaySessionsCount = Number(todayRow.todaySessionsCount || 0);

    const snapshots = await this._fetchLiveCardSnapshots(actor, {});
    const counts = { total: snapshots.length, unused: 0, active: 0, expired: 0, disabled: 0 };
    for (const s of snapshots) {
      if (s.status === 'UNUSED') counts.unused += 1;
      else if (s.status === 'ACTIVE') counts.active += 1;
      else if (s.status === 'EXPIRED') counts.expired += 1;
      else if (s.status === 'DISABLED') counts.disabled += 1;
    }

    const [rev] = await this.pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN DATE(created_at) = CURDATE() THEN total_cost ELSE 0 END), 0) AS dailyRev,
         COALESCE(SUM(CASE WHEN MONTH(created_at) = MONTH(CURDATE()) AND YEAR(created_at) = YEAR(CURDATE()) THEN total_cost ELSE 0 END), 0) AS monthlyRev,
         COUNT(*) AS batchesCount
       FROM voucher_batches
       ${isSuper ? '' : 'WHERE reseller_id = ?'}`,
      params
    );

    // Activated card sales (today + current month), preserving deleted cards via voucher_cards_archive
    let activatedSales = {
      todayCount: 0,
      todayRetailSales: 0,
      todayAdminRevenue: 0,
      monthCount: 0,
      monthRetailSales: 0,
      monthAdminRevenue: 0,
    };
    try {
      const [actLive] = await this.pool.query(
        `SELECT
           SUM(CASE WHEN DATE(eff_first) = CURDATE() THEN 1 ELSE 0 END) AS todayCount,
           COALESCE(SUM(CASE WHEN DATE(eff_first) = CURDATE() THEN unit_price ELSE 0 END), 0) AS todayRetailSales,
           COALESCE(SUM(CASE WHEN DATE(eff_first) = CURDATE() THEN (CASE WHEN reseller_role = 'SUPER_ADMIN' THEN unit_price ELSE unit_cost END) ELSE 0 END), 0) AS todayAdminRevenue,
           SUM(CASE WHEN MONTH(eff_first) = MONTH(CURDATE()) AND YEAR(eff_first) = YEAR(CURDATE()) THEN 1 ELSE 0 END) AS monthCount,
           COALESCE(SUM(CASE WHEN MONTH(eff_first) = MONTH(CURDATE()) AND YEAR(eff_first) = YEAR(CURDATE()) THEN unit_price ELSE 0 END), 0) AS monthRetailSales,
           COALESCE(SUM(CASE WHEN MONTH(eff_first) = MONTH(CURDATE()) AND YEAR(eff_first) = YEAR(CURDATE()) THEN (CASE WHEN reseller_role = 'SUPER_ADMIN' THEN unit_price ELSE unit_cost END) ELSE 0 END), 0) AS monthAdminRevenue
         FROM (
           SELECT COALESCE(vc.first_used_at, agg.first_session_start) AS eff_first,
                  COALESCE(vb.unit_price, pm.price, 0) AS unit_price,
                  COALESCE(vb.unit_cost, pm.cost_price, 0) AS unit_cost,
                  COALESCE(r.role, 'RESELLER') AS reseller_role
           FROM voucher_cards vc
           LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
           LEFT JOIN voucher_batches vb ON vb.id = vc.batch_id
           LEFT JOIN resellers r ON r.id = vc.reseller_id
           LEFT JOIN (
             SELECT username, MIN(acctstarttime) AS first_session_start
             FROM radacct
             GROUP BY username
           ) agg ON agg.username = vc.username
           WHERE COALESCE(vc.first_used_at, agg.first_session_start) IS NOT NULL
             ${isSuper ? '' : 'AND vc.reseller_id = ?'}
           UNION ALL
           SELECT vca.first_used_at AS eff_first,
                  vca.unit_price,
                  vca.unit_cost,
                  vca.reseller_role
           FROM voucher_cards_archive vca
           WHERE vca.first_used_at IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM voucher_cards vc2 WHERE vc2.username = vca.username)
             ${isSuper ? '' : 'AND vca.reseller_id = ?'}
         ) sales_u
         WHERE eff_first >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
        isSuper ? [] : [actor.id, actor.id]
      );
      if (actLive[0]) {
        activatedSales = {
          todayCount: Number(actLive[0].todayCount || 0),
          todayRetailSales: Number(actLive[0].todayRetailSales || 0),
          todayAdminRevenue: Number(actLive[0].todayAdminRevenue || 0),
          monthCount: Number(actLive[0].monthCount || 0),
          monthRetailSales: Number(actLive[0].monthRetailSales || 0),
          monthAdminRevenue: Number(actLive[0].monthAdminRevenue || 0),
        };
      }
    } catch {
      // Fallback if archive table not ready yet
    }

    const [recentBatches] = await this.pool.query(
      `SELECT vb.*, pm.display_name AS profile_display_name, r.name AS reseller_name
       FROM voucher_batches vb
       LEFT JOIN profiles_meta pm ON pm.id = vb.profile_id
       LEFT JOIN resellers r ON r.id = vb.reseller_id
       ${isSuper ? '' : 'WHERE vb.reseller_id = ?'}
       ORDER BY vb.id DESC LIMIT 6`,
      params
    );

    // Real Hourly Traffic & Peak Users from `radacct` (last 8 hours grouped by DATE + HOUR so yesterday & today never collide)
    const [hourlyRows] = await this.pool.query(
      `SELECT DATE_FORMAT(ra.acctstarttime, '%Y-%m-%d %H') AS hrKey,
              COUNT(DISTINCT ra.username) AS users,
              COALESCE(SUM(ra.acctoutputoctets), 0) AS dlBytes,
              COALESCE(SUM(ra.acctinputoctets), 0) AS ulBytes,
              COALESCE(SUM(GREATEST(ra.acctsessiontime, 1)), 0) AS totalSecs
       FROM radacct ra
       WHERE ra.acctstarttime >= DATE_SUB(NOW(), INTERVAL 8 HOUR)
       ${isSuper ? '' : 'AND (EXISTS (SELECT 1 FROM voucher_cards vc WHERE vc.username = ra.username AND vc.reseller_id = ?) OR EXISTS (SELECT 1 FROM voucher_cards_archive vca WHERE vca.username = ra.username AND vca.reseller_id = ?))'}
       GROUP BY DATE_FORMAT(ra.acctstarttime, '%Y-%m-%d %H')
       ORDER BY hrKey ASC`,
      isSuper ? [] : [actor.id, actor.id]
    );

    const byHourKey = new Map();
    for (const r of hourlyRows) {
      byHourKey.set(String(r.hrKey), r);
    }

    const pad2 = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const slots = [];
    for (let offset = 7; offset >= 0; offset--) {
      const slotDate = new Date(now.getTime() - offset * 3600000);
      const hrKey = `${slotDate.getFullYear()}-${pad2(slotDate.getMonth() + 1)}-${pad2(slotDate.getDate())} ${pad2(slotDate.getHours())}`;
      const row = byHourKey.get(hrKey);
      const dlBytes = Number(row?.dlBytes || 0);
      const ulBytes = Number(row?.ulBytes || 0);
      const users = Number(row?.users || 0);
      const secs = Math.max(Number(row?.totalSecs || 0), 1);
      const dlMbps = row ? Number(((dlBytes * 8) / (secs * 1000000)).toFixed(1)) : 0;
      const ulMbps = row ? Number(((ulBytes * 8) / (secs * 1000000)).toFixed(1)) : 0;
      const totalGb = Number(((dlBytes + ulBytes) / (1024 * 1024 * 1024)).toFixed(2));
      const label = pad2(slotDate.getHours()) + ':00';

      slots.push({ time: label, downloadMbps: dlMbps, uploadMbps: ulMbps, users, totalGb });
    }

    const trafficHistory = slots.map((s) => ({
      time: s.time,
      downloadMbps: s.downloadMbps,
      uploadMbps: s.uploadMbps,
    }));

    const peakHoursHistory = slots.map((s) => ({
      time: s.time,
      users: s.users,
      totalGb: s.totalGb,
    }));

    return {
      activeSessions: Number(activeRows[0]?.activeSessions || 0),
      totalUploadBytes: todayUploadBytes,
      totalDownloadBytes: todayDownloadBytes,
      todayUploadBytes,
      todayDownloadBytes,
      todayTotalBytes,
      todaySessionsCount,
      liveUploadBytes,
      liveDownloadBytes,
      liveTotalBytes,
      vouchers: counts,
      revenue: {
        daily: Number(rev[0]?.dailyRev || 0),
        monthly: Number(rev[0]?.monthlyRev || 0),
        batchesCount: Number(rev[0]?.batchesCount || 0),
      },
      activatedSales,
      trafficHistory,
      peakHoursHistory,
      recentBatches,
    };
  }

  // --- Comprehensive Financial, Sales & Consumption Reports ---
  async getReportsSummary(actor, filters = {}) {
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

    const [nasRows] = await this.pool.query('SELECT nasname, shortname FROM nas ORDER BY id ASC').catch(() => [[]]);
    const nasNameMap = new Map((nasRows || []).map((n) => [String(n.nasname), n.shortname || n.nasname]));

    // 1. Sessions & Data Consumption in Period (from radacct + radacct_archive)
    const sessionConditions = [
      `((ra.acctstarttime BETWEEN ? AND ?) OR (ra.acctstoptime BETWEEN ? AND ?)${range.includesToday ? ' OR (ra.acctstoptime IS NULL AND ra.acctstarttime <= ?)' : ''})`,
    ];
    const sessionParams = [range.startSql, range.endSql, range.startSql, range.endSql];
    if (range.includesToday) sessionParams.push(range.endSql);

    if (nasIp) {
      sessionConditions.push('ra.nasipaddress = ?');
      sessionParams.push(nasIp);
    }

    const buildSessionJoinSql = (useArchives) => {
      const acctTable = useArchives
        ? `(SELECT username, nasipaddress, acctstarttime, acctstoptime, acctupdatetime, acctsessiontime, acctinputoctets, acctoutputoctets FROM radacct
            UNION ALL
            SELECT username, nasipaddress, acctstarttime, acctstoptime, acctupdatetime, acctsessiontime, acctinputoctets, acctoutputoctets FROM radacct_archive)`
        : 'radacct';
      const cardMetaJoin = useArchives
        ? `LEFT JOIN (
             SELECT vc.username, vc.reseller_id, vc.profile_id FROM voucher_cards vc
             UNION ALL
             SELECT vca.username, vca.reseller_id, vca.profile_id FROM voucher_cards_archive vca
             WHERE NOT EXISTS (SELECT 1 FROM voucher_cards vc2 WHERE vc2.username = vca.username)
           ) cm ON cm.username = ra.username`
        : 'LEFT JOIN voucher_cards cm ON cm.username = ra.username';

      const extraConds = [];
      const extraParams = [];
      if (resellerId) {
        extraConds.push('cm.reseller_id = ?');
        extraParams.push(resellerId);
      }
      if (profileId) {
        extraConds.push('cm.profile_id = ?');
        extraParams.push(profileId);
      }

      const whereSql = `WHERE ${[...sessionConditions, ...extraConds].join(' AND ')}`;
      return {
        sql: `SELECT ra.username,
                     ra.nasipaddress,
                     DATE(COALESCE(ra.acctstoptime, ra.acctstarttime)) AS dayKey,
                     COUNT(*) AS sessions_count,
                     COALESCE(SUM(ra.acctinputoctets), 0) AS upload_bytes,
                     COALESCE(SUM(ra.acctoutputoctets), 0) AS download_bytes,
                     COALESCE(SUM(ra.acctsessiontime), 0) AS session_seconds
              FROM ${acctTable} ra
              ${cardMetaJoin}
              ${whereSql}
              GROUP BY ra.username, ra.nasipaddress, DATE(COALESCE(ra.acctstoptime, ra.acctstarttime))`,
        params: [...sessionParams, ...extraParams],
      };
    };

    let sessionAggRows = [];
    try {
      const q = buildSessionJoinSql(true);
      const [rows] = await this.pool.query(q.sql, q.params);
      sessionAggRows = rows;
    } catch {
      const q = buildSessionJoinSql(false);
      const [rows] = await this.pool.query(q.sql, q.params);
      sessionAggRows = rows;
    }

    let totalUploadBytes = 0;
    let totalDownloadBytes = 0;
    let totalSessions = 0;
    let totalSessionSeconds = 0;
    const uniqueSessionUsers = new Set();
    const dayConsumptionMap = new Map();
    const nasMap = new Map();
    const userSessionBytesMap = new Map();

    for (const row of sessionAggRows) {
      const up = Number(row.upload_bytes || 0);
      const down = Number(row.download_bytes || 0);
      const tot = up + down;
      const cnt = Number(row.sessions_count || 0);
      const secs = Number(row.session_seconds || 0);
      const dk = toLocalDayKey(row.dayKey);
      const nIp = String(row.nasipaddress || 'غير معروف');

      totalUploadBytes += up;
      totalDownloadBytes += down;
      totalSessions += cnt;
      totalSessionSeconds += secs;
      if (row.username) {
        uniqueSessionUsers.add(row.username);
        userSessionBytesMap.set(row.username, (userSessionBytesMap.get(row.username) || 0) + tot);
      }

      if (dk) {
        const curDay = dayConsumptionMap.get(dk) || { upload: 0, download: 0, total: 0, sessions: 0 };
        curDay.upload += up;
        curDay.download += down;
        curDay.total += tot;
        curDay.sessions += cnt;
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
      curNas.sessions_count += cnt;
      if (row.username) curNas.users.add(row.username);
      curNas.upload_bytes += up;
      curNas.download_bytes += down;
      curNas.total_bytes += tot;
      nasMap.set(nIp, curNas);
    }

    const totalBytes = totalUploadBytes + totalDownloadBytes;

    // Optional NAS user filter for activated cards mode
    let nasUserFilterSet = null;
    if (nasIp) {
      nasUserFilterSet = uniqueSessionUsers;
    }

    // 2. Fetch Activated Cards (live + archived) across [prevStartSql, endSql]
    const cardFilterConds = [];
    const cardFilterParams = [];
    if (resellerId) {
      cardFilterConds.push('vc.reseller_id = ?');
      cardFilterParams.push(resellerId);
    }
    if (profileId) {
      cardFilterConds.push('vc.profile_id = ?');
      cardFilterParams.push(profileId);
    }
    const cardWhereSql = cardFilterConds.length ? `WHERE ${cardFilterConds.join(' AND ')}` : '';

    const [liveCardRows] = await this.pool.query(
      `SELECT vc.id, vc.username, vc.reseller_id, vc.profile_id, vc.batch_id,
              vc.status AS raw_status, vc.first_used_at, vc.expires_at, vc.created_at,
              pm.name AS profile_name, pm.display_name AS profile_display_name,
              pm.time_limit, pm.data_limit_mb, pm.validity_days,
              COALESCE(vb.unit_price, pm.price, 0) AS unit_price,
              COALESCE(vb.unit_cost, pm.cost_price, 0) AS unit_cost,
              vb.batch_code,
              COALESCE(r.role, 'RESELLER') AS reseller_role,
              r.name AS reseller_name,
              COALESCE(agg.session_count, 0) AS session_count,
              COALESCE(agg.open_sessions, 0) AS open_sessions,
              agg.first_session_start,
              agg.last_session_stop,
              COALESCE(agg.total_time, 0) AS total_time,
              COALESCE(agg.total_up, 0) AS total_up,
              COALESCE(agg.total_down, 0) AS total_down,
              (CASE WHEN rc_dis.username IS NOT NULL THEN 1 ELSE 0 END) AS has_reject
       FROM voucher_cards vc
       LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
       LEFT JOIN voucher_batches vb ON vb.id = vc.batch_id
       LEFT JOIN resellers r ON r.id = vc.reseller_id
       LEFT JOIN (
         SELECT username,
                COUNT(*) AS session_count,
                SUM(CASE WHEN acctstoptime IS NULL THEN 1 ELSE 0 END) AS open_sessions,
                MIN(acctstarttime) AS first_session_start,
                MAX(COALESCE(acctstoptime, acctupdatetime, acctstarttime)) AS last_session_stop,
                COALESCE(SUM(acctsessiontime), 0) AS total_time,
                COALESCE(SUM(acctinputoctets), 0) AS total_up,
                COALESCE(SUM(acctoutputoctets), 0) AS total_down
         FROM radacct
         GROUP BY username
       ) agg ON agg.username = vc.username
       LEFT JOIN (
         SELECT DISTINCT username FROM radcheck WHERE attribute = 'Auth-Type' AND value = 'Reject'
       ) rc_dis ON rc_dis.username = vc.username
       ${cardWhereSql}`,
      cardFilterParams
    );

    const nowMs = Date.now();
    const liveUsernamesSet = new Set();
    const allNormalizedCards = [];

    for (const row of liveCardRows) {
      liveUsernamesSet.add(row.username);
      const live = computeLiveStatusFromRow(row, nowMs);
      allNormalizedCards.push({
        username: row.username,
        reseller_id: Number(row.reseller_id),
        reseller_role: row.reseller_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
        reseller_name: row.reseller_name || '-',
        profile_id: Number(row.profile_id),
        profile_name: row.profile_name || '-',
        profile_display_name: row.profile_display_name || row.profile_name || '-',
        batch_code: row.batch_code || '-',
        unit_price: Number(row.unit_price || 0),
        unit_cost: Number(row.unit_cost || 0),
        status: live.status,
        primary_expired_reason: live.primary_expired_reason,
        first_used_at: live.first_used_at,
        used_total_bytes: live.used_total_bytes,
        used_uptime_seconds: live.used_uptime_seconds,
      });
    }

    try {
      const archConds = [];
      const archParams = [];
      if (resellerId) {
        archConds.push('vca.reseller_id = ?');
        archParams.push(resellerId);
      }
      if (profileId) {
        archConds.push('vca.profile_id = ?');
        archParams.push(profileId);
      }
      const archWhere = archConds.length ? `WHERE ${archConds.join(' AND ')}` : '';
      const [archRows] = await this.pool.query(
        `SELECT vca.*, r.name AS reseller_name
         FROM voucher_cards_archive vca
         LEFT JOIN resellers r ON r.id = vca.reseller_id
         ${archWhere}`,
        archParams
      );
      for (const a of archRows) {
        if (liveUsernamesSet.has(a.username)) continue;
        allNormalizedCards.push({
          username: a.username,
          reseller_id: Number(a.reseller_id),
          reseller_role: a.reseller_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
          reseller_name: a.reseller_name || '-',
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
        });
      }
    } catch {
      // Ignore if archive table unavailable
    }

    const inCurrentRange = (val) => {
      const dk = toLocalDayKey(val);
      return dk >= range.dateFrom && dk <= range.dateTo;
    };
    const inPrevRange = (val) => {
      const dk = toLocalDayKey(val);
      return dk >= range.prevDateFrom && dk <= range.prevDateTo;
    };

    const activatedInRange = allNormalizedCards.filter((c) => {
      if (!c.first_used_at) return false;
      if (nasUserFilterSet && !nasUserFilterSet.has(c.username)) return false;
      return inCurrentRange(c.first_used_at);
    });
    const activatedInPrev = allNormalizedCards.filter((c) => {
      if (!c.first_used_at) return false;
      if (nasUserFilterSet && !nasUserFilterSet.has(c.username)) return false;
      return inPrevRange(c.first_used_at);
    });

    // 3. Batch Issuance rows in current and previous ranges
    const batchConds = ['vb.created_at BETWEEN ? AND ?'];
    const batchParams = [range.prevStartSql, range.endSql];
    if (resellerId) {
      batchConds.push('vb.reseller_id = ?');
      batchParams.push(resellerId);
    }
    if (profileId) {
      batchConds.push('vb.profile_id = ?');
      batchParams.push(profileId);
    }
    const [batchRows] = await this.pool.query(
      `SELECT vb.*, pm.name AS profile_name, pm.display_name AS profile_display_name,
              pm.price AS cur_price, pm.cost_price AS cur_cost_price,
              COALESCE(r.role, 'RESELLER') AS reseller_role, r.name AS reseller_name
       FROM voucher_batches vb
       LEFT JOIN profiles_meta pm ON pm.id = vb.profile_id
       LEFT JOIN resellers r ON r.id = vb.reseller_id
       WHERE ${batchConds.join(' AND ')}`,
      batchParams
    );

    const batchesInRange = batchRows.filter((b) => inCurrentRange(b.created_at));
    const batchesInPrev = batchRows.filter((b) => inPrevRange(b.created_at));

    // 4. Deposits in range
    const depConds = [`rt.type = 'DEPOSIT'`, 'rt.created_at BETWEEN ? AND ?'];
    const depParams = [range.startSql, range.endSql];
    if (resellerId) {
      depConds.push('rt.reseller_id = ?');
      depParams.push(resellerId);
    }
    const [depRows] = await this.pool.query(
      `SELECT rt.reseller_id, COALESCE(SUM(rt.amount), 0) AS total_deposit
       FROM reseller_transactions rt
       WHERE ${depConds.join(' AND ')}
       GROUP BY rt.reseller_id`,
      depParams
    );
    const depositByReseller = new Map(depRows.map((d) => [Number(d.reseller_id), Number(d.total_deposit || 0)]));
    const depositsTotal = depRows.reduce((s, d) => s + Number(d.total_deposit || 0), 0);

    // 5. Compute KPIs & Breakdowns according to selected mode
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
        const qty = Number(b.quantity || 0);
        const uPrice = Number(b.unit_price ?? b.cur_price ?? 0);
        const uCost = Number(b.unit_cost ?? b.cur_cost_price ?? 0);
        const rSales = Number(b.total_price ?? (uPrice * qty));
        const wTotal = Number(b.total_cost ?? (uCost * qty));
        const isSuperBatch = b.reseller_role === 'SUPER_ADMIN';
        const aRev = isSuperBatch ? rSales : wTotal;
        const rMargin = isSuperBatch ? 0 : Math.max(0, rSales - wTotal);

        cardsCount += qty;
        retailSales += rSales;
        wholesaleTotal += wTotal;
        adminRevenue += aRev;
        resellerMargin += rMargin;

        const pEntry = addProfileRow(Number(b.profile_id), b.profile_name || '-', b.profile_display_name || '-', uPrice, uCost);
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
        const qty = Number(b.quantity || 0);
        const uPrice = Number(b.unit_price ?? b.cur_price ?? 0);
        const rSales = Number(b.total_price ?? (uPrice * qty));
        const wTotal = Number(b.total_cost || 0);
        const isSuperBatch = b.reseller_role === 'SUPER_ADMIN';
        prevCardsCount += qty;
        prevRetailSales += rSales;
        prevAdminRevenue += isSuperBatch ? rSales : wTotal;
      }

      // Still populate activated expiry stats for the period as helpful context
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

    // Build continuous byDay array (up to 366 days)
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

    // Resellers summary (for Super Admin)
    let byReseller = [];
    if (isSuper) {
      const [allResellers] = await this.pool.query(
        'SELECT id, name, username, role, balance, credit_limit FROM resellers ORDER BY id ASC'
      );
      const [unusedRows] = await this.pool.query(
        `SELECT vc.reseller_id, COUNT(*) AS unused_cnt
         FROM voucher_cards vc
         WHERE vc.first_used_at IS NULL
           AND vc.status = 'UNUSED'
           AND NOT EXISTS (SELECT 1 FROM radacct ra WHERE ra.username = vc.username)
           ${profileId ? 'AND vc.profile_id = ?' : ''}
         GROUP BY vc.reseller_id`,
        profileId ? [profileId] : []
      );
      const unusedByRes = new Map(unusedRows.map((u) => [Number(u.reseller_id), Number(u.unused_cnt || 0)]));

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

      byReseller = allResellers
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
      availableNas: (nasRows || []).map((n) => ({ nasname: n.nasname, shortname: n.shortname || n.nasname })),
    };
  }

  // --- Batches & Bulk Voucher Generation ---
  async getBatches(actor) {
    const isSuper = actor.role === 'SUPER_ADMIN';
    const [rows] = await this.pool.query(
      `SELECT vb.*, pm.display_name AS profile_display_name, pm.speed_limit, pm.price,
              r.name AS reseller_name
       FROM voucher_batches vb
       LEFT JOIN profiles_meta pm ON pm.id = vb.profile_id
       LEFT JOIN resellers r ON r.id = vb.reseller_id
       ${isSuper ? '' : 'WHERE vb.reseller_id = ?'}
       ORDER BY vb.id DESC LIMIT 100`,
      isSuper ? [] : [actor.id]
    );
    return rows;
  }

  _parseSimultaneousUse(rawValue) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
      return null;
    }
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw makeError('عدد المستخدمين يجب أن يكون رقماً صحيحاً بين 1 و 200', 400);
    }
    return parsed;
  }

  async _applyCardSimultaneousUse(conn, username, customLimit, profileDefaultLimit = 1) {
    const parsed = this._parseSimultaneousUse(customLimit);
    const defaultLimit = Number(profileDefaultLimit || 1) || 1;

    await conn.query(
      `DELETE FROM radcheck WHERE username = ? AND attribute = 'Simultaneous-Use'`,
      [username]
    );
    await conn.query(
      `DELETE FROM radreply WHERE username = ? AND attribute = 'Port-Limit'`,
      [username]
    );
    await conn.query(
      `DELETE FROM radusergroup WHERE username = ? AND groupname LIKE '__sim_use_%'`,
      [username]
    );

    if (parsed !== null && parsed !== defaultLimit) {
      const grp = `__sim_use_${parsed}`;
      await conn.query(
        `INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Simultaneous-Use', ':=', ?)`,
        [username, String(parsed)]
      );
      await conn.query(
        `INSERT INTO radreply (username, attribute, op, value) VALUES (?, 'Port-Limit', ':=', ?)`,
        [username, String(parsed)]
      );
      await conn.query(
        `DELETE FROM radgroupcheck WHERE groupname = ? AND attribute = 'Simultaneous-Use'`,
        [grp]
      );
      await conn.query(
        `INSERT INTO radgroupcheck (groupname, attribute, op, value) VALUES (?, 'Simultaneous-Use', ':=', ?)`,
        [grp, String(parsed)]
      );
      await conn.query(
        `DELETE FROM radgroupreply WHERE groupname = ? AND attribute = 'Port-Limit'`,
        [grp]
      );
      await conn.query(
        `INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES (?, 'Port-Limit', ':=', ?)`,
        [grp, String(parsed)]
      );
      await conn.query(
        `INSERT INTO radusergroup (username, groupname, priority) VALUES (?, ?, 2)`,
        [username, grp]
      );
      return parsed;
    }

    return null;
  }

  async generateBatch(dto, actor) {
    const generationMode = String(dto.generationMode || 'RANDOM').toUpperCase() === 'CUSTOM' ? 'CUSTOM' : 'RANDOM';
    let quantity = Number(dto.quantity);
    let customUsername = '';
    let customPassword = '';
    let customNotes = '';
    let requestedSimUse = null;

    if (generationMode === 'CUSTOM') {
      quantity = 1;
      customUsername = String(dto.customUsername || '').trim();
      if (!/^[A-Za-z0-9._@-]{2,64}$/.test(customUsername)) {
        throw makeError(
          'اسم المستخدم للكرت المخصص يجب أن يكون من 2 إلى 64 حرفاً باللغة الإنجليزية أو الأرقام (بدون مسافات، ويسمح بـ . _ - @)',
          400
        );
      }
      const voucherType = dto.voucherType === 'USER_PASS' ? 'USER_PASS' : 'PIN_ONLY';
      if (voucherType === 'USER_PASS') {
        customPassword = String(dto.customPassword || '').trim();
        if (!customPassword || customPassword.length < 2 || customPassword.length > 64 || /\s/.test(customPassword)) {
          throw makeError('يرجى إدخال كلمة مرور صالحة (من 2 إلى 64 حرفاً بدون مسافات)', 400);
        }
      } else {
        customPassword = customUsername;
      }
      requestedSimUse = this._parseSimultaneousUse(dto.simultaneousUse);
      customNotes = String(dto.notes || '').trim().slice(0, 255);
    } else if (!quantity || quantity < 1 || quantity > 10000) {
      throw new Error('عدد الكروت يجب أن يكون بين 1 و 10,000 كرت');
    }

    const targetResellerId =
      actor.role === 'SUPER_ADMIN' && dto.resellerId ? Number(dto.resellerId) : actor.id;

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      // 1. Lock Profile
      const [profileRows] = await conn.query(
        'SELECT * FROM profiles_meta WHERE id = ? AND is_active = 1 FOR UPDATE',
        [Number(dto.profileId)]
      );
      if (profileRows.length === 0) {
        throw new Error('الباقة المختارة غير موجودة أو غير مفعلة. يرجى إضافة باقة أولاً.');
      }
      const profile = profileRows[0];

      // 2. Lock Reseller
      const [resellerRows] = await conn.query(
        'SELECT * FROM resellers WHERE id = ? AND is_active = 1 FOR UPDATE',
        [targetResellerId]
      );
      if (resellerRows.length === 0) {
        throw new Error('حساب الموزع غير موجود أو موقوف');
      }
      const reseller = resellerRows[0];

      const unitCost = Number(profile.cost_price);
      const totalCost = Number((unitCost * quantity).toFixed(2));
      const unitPrice = Number(profile.price || 0);
      const totalPrice = Number((unitPrice * quantity).toFixed(2));
      const balanceBefore = Number(reseller.balance);
      const creditLimit = Number(reseller.credit_limit);

      if (reseller.role !== 'SUPER_ADMIN' && totalCost > balanceBefore + creditLimit) {
        throw new Error(
          `رصيد الموزع غير كافٍ. المطلوب: ${totalCost} ر.ي، المتاح (شامل الائتمان): ${(balanceBefore + creditLimit).toFixed(2)} ر.ي`
        );
      }

      // 3. Collision-free generation against `radcheck` & `voucher_cards`
      const batchCode = `B-${Date.now().toString(36).toUpperCase().slice(-5)}-${randomCode(3, CHARSETS.ALPHANUMERIC_UPPER)}`;
      let prefix = String(dto.prefix || '').trim();
      let codeLength = Number(dto.codeLength || 8);
      let charsetType = CHARSETS[dto.charsetType] ? dto.charsetType : 'NUMERIC';
      const cards = [];

      if (generationMode === 'CUSTOM') {
        const [dupRc] = await conn.query('SELECT username FROM radcheck WHERE username = ? LIMIT 1', [customUsername]);
        const [dupVc] = await conn.query('SELECT username FROM voucher_cards WHERE username = ? LIMIT 1', [customUsername]);
        if (dupRc.length > 0 || dupVc.length > 0) {
          throw makeError(`اسم المستخدم (${customUsername}) مستخدم بالفعل في النظام، يرجى اختيار اسم أو رقم آخر`, 400);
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
        const randomPartLen = Math.max(4, codeLength - prefix.length);
        const alphabet = CHARSETS[charsetType];
        const accepted = new Set();
        let attempts = 0;

        while (accepted.size < quantity && attempts < 12) {
          attempts++;
          const needed = quantity - accepted.size;
          const sampleCount = Math.ceil(needed * 1.05);
          const candidates = new Set();

          while (candidates.size < sampleCount) {
            const candidate = `${prefix}${randomCode(randomPartLen, alphabet)}`;
            if (!accepted.has(candidate)) candidates.add(candidate);
          }

          const candidateList = Array.from(candidates);
          const existingSet = new Set();

          for (let i = 0; i < candidateList.length; i += CHUNK_SIZE) {
            const slice = candidateList.slice(i, i + CHUNK_SIZE);
            const placeholders = slice.map(() => '?').join(',');
            const [existingRows] = await conn.query(
              `SELECT username FROM radcheck WHERE username IN (${placeholders})`,
              slice
            );
            for (const row of existingRows) existingSet.add(String(row.username));
          }

          for (const username of candidateList) {
            if (accepted.size >= quantity) break;
            if (!existingSet.has(username)) {
              accepted.add(username);
              const seq = String(accepted.size).padStart(4, '0');
              const cleartextPassword =
                dto.voucherType === 'USER_PASS' ? randomCode(5, CHARSETS.ALPHANUMERIC_MIXED) : username;
              cards.push({
                username,
                cleartextPassword,
                serialNumber: `${batchCode}-${seq}`,
              });
            }
          }
        }

        if (cards.length < quantity) {
          throw new Error('تعذر توليد كروت فريدة بالمعايير الحالية. يرجى زيادة طول الكود.');
        }
      }

      const effectiveNotes = generationMode === 'CUSTOM' ? (customNotes || null) : (dto.notes || null);
      const savedSimUse =
        generationMode === 'CUSTOM' && requestedSimUse !== null && requestedSimUse !== Number(profile.simultaneous_use || 1)
          ? requestedSimUse
          : null;

      // 4. Insert Batch Header
      const templateId = dto.templateId && Number(dto.templateId) > 0 ? Number(dto.templateId) : null;
      const [batchRes] = await conn.query(
        `INSERT INTO voucher_batches
          (batch_code, profile_id, quantity, reseller_id, voucher_type, prefix, code_length, charset_type, unit_cost, total_cost, unit_price, total_price, notes, template_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          batchCode,
          profile.id,
          quantity,
          targetResellerId,
          dto.voucherType === 'USER_PASS' ? 'USER_PASS' : 'PIN_ONLY',
          prefix,
          codeLength,
          charsetType,
          unitCost,
          totalCost,
          unitPrice,
          totalPrice,
          effectiveNotes,
          templateId,
        ]
      );
      const batchId = batchRes.insertId;

      // 5. Chunked Bulk Inserts into `radcheck`, `radusergroup`, `voucher_cards`
      for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
        const chunk = cards.slice(i, i + CHUNK_SIZE);

        const rcPlaceholders = chunk.map(() => '(?, ?, ?, ?)').join(',');
        const rcValues = chunk.flatMap((c) => [c.username, 'Cleartext-Password', ':=', c.cleartextPassword]);
        await conn.query(
          `INSERT INTO radcheck (username, attribute, op, value) VALUES ${rcPlaceholders}`,
          rcValues
        );

        const rugPlaceholders = chunk.map(() => '(?, ?, ?)').join(',');
        const rugValues = chunk.flatMap((c) => [c.username, profile.name, 1]);
        await conn.query(
          `INSERT INTO radusergroup (username, groupname, priority) VALUES ${rugPlaceholders}`,
          rugValues
        );

        const vcPlaceholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',');
        const vcValues = chunk.flatMap((c) => [
          batchId,
          targetResellerId,
          profile.id,
          c.username,
          c.cleartextPassword,
          c.serialNumber,
          'UNUSED',
          effectiveNotes,
          savedSimUse,
        ]);
        await conn.query(
          `INSERT INTO voucher_cards (batch_id, reseller_id, profile_id, username, cleartext_password, serial_number, status, notes, simultaneous_use)
           VALUES ${vcPlaceholders}`,
          vcValues
        );
      }

      if (generationMode === 'CUSTOM' && requestedSimUse !== null) {
        await this._applyCardSimultaneousUse(conn, customUsername, requestedSimUse, profile.simultaneous_use);
      }

      // 6. Deduct Reseller Balance & Ledger
      const balanceAfter = Number((balanceBefore - totalCost).toFixed(2));
      await conn.query('UPDATE resellers SET balance = ? WHERE id = ?', [balanceAfter, targetResellerId]);
      const txDesc = generationMode === 'CUSTOM'
        ? `إنشاء كرت مخصص (${customUsername}) - ${profile.display_name} - دفعة ${batchCode}`
        : `توليد ${quantity} كرت (${profile.display_name}) - دفعة ${batchCode}`;
      await conn.query(
        `INSERT INTO reseller_transactions
          (reseller_id, batch_id, type, amount, balance_before, balance_after, description)
         VALUES (?, ?, 'BATCH_DEDUCTION', ?, ?, ?, ?)`,
        [
          targetResellerId,
          batchId,
          totalCost,
          balanceBefore,
          balanceAfter,
          txDesc,
        ]
      );

      await conn.commit();
      return {
        batchId,
        batchCode,
        quantity,
        profileName: profile.name,
        profileDisplayName: profile.display_name,
        price: Number(profile.price),
        totalCost,
        balanceAfter,
        cards,
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async getBatchForPrint(batchId, actor) {
    const params = [batchId];
    let rbacSql = '';
    if (actor.role !== 'SUPER_ADMIN') {
      rbacSql = 'AND vb.reseller_id = ?';
      params.push(actor.id);
    }

    const [batches] = await this.pool.query(
      `SELECT vb.*, pm.display_name AS profile_display_name, pm.price, pm.speed_limit,
              pm.time_limit, pm.data_limit_mb, pm.validity_days, r.name AS reseller_name
       FROM voucher_batches vb
       LEFT JOIN profiles_meta pm ON pm.id = vb.profile_id
       LEFT JOIN resellers r ON r.id = vb.reseller_id
       WHERE vb.id = ? ${rbacSql}`,
      params
    );

    if (batches.length === 0) {
      throw new Error('الدفعة غير موجودة أو غير مصرح لك بالوصول إليها');
    }

    const [cards] = await this.pool.query(
      `SELECT username, cleartext_password AS cleartextPassword, serial_number AS serialNumber, status
       FROM voucher_cards
       WHERE batch_id = ?
       ORDER BY id ASC`,
      [batchId]
    );

    return { batch: batches[0], cards };
  }

  // --- Cards Directory, Pagination, Filtering & Bulk Actions ---
  async getCardsDirectory(actor, filters = {}) {
    const limit = normalizePageSize(filters.limit);
    const requestedPage = Math.max(1, parseInt(filters.page, 10) || 1);

    const allSnapshots = await this._fetchLiveCardSnapshots(actor, filters);
    const statusCounts = { ALL: allSnapshots.length, UNUSED: 0, ACTIVE: 0, EXPIRED: 0, DISABLED: 0 };
    const expiredReasonCounts = { ALL: 0, TIME: 0, VALIDITY: 0, DATA: 0, OTHER: 0 };

    for (const s of allSnapshots) {
      if (Object.prototype.hasOwnProperty.call(statusCounts, s.status)) {
        statusCounts[s.status] += 1;
      }
      if (s.status === 'EXPIRED') {
        expiredReasonCounts.ALL += 1;
        const reasonKey = s.primary_expired_reason && Object.prototype.hasOwnProperty.call(expiredReasonCounts, s.primary_expired_reason)
          ? s.primary_expired_reason
          : 'OTHER';
        expiredReasonCounts[reasonKey] += 1;
      }
    }

    const filteredSnapshots = this._applyLiveStatusFilters(allSnapshots, filters).slice();
    const sort = filters.sort || 'newest';
    if (sort === 'oldest') {
      filteredSnapshots.sort((a, b) => a.id - b.id);
    } else if (sort === 'username_asc') {
      filteredSnapshots.sort((a, b) => String(a.username).localeCompare(String(b.username)));
    } else if (sort === 'expires_asc') {
      filteredSnapshots.sort((a, b) => {
        const ea = a.expires_at ? new Date(a.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
        const eb = b.expires_at ? new Date(b.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
        return ea !== eb ? ea - eb : b.id - a.id;
      });
    } else {
      filteredSnapshots.sort((a, b) => b.id - a.id);
    }

    const total = filteredSnapshots.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(requestedPage, totalPages);
    const offset = (safePage - 1) * limit;
    const pageSnapshots = filteredSnapshots.slice(offset, offset + limit);

    let cards = [];
    if (pageSnapshots.length > 0) {
      const pageIds = pageSnapshots.map((s) => s.id);
      const pageUsernames = pageSnapshots.map((s) => s.username);

      const [baseRows] = await this.pool.query(
        `SELECT vc.*,
                pm.name AS profile_name,
                pm.display_name AS profile_display_name,
                pm.speed_limit,
                pm.data_limit_mb,
                pm.time_limit,
                pm.validity_days,
                pm.simultaneous_use AS profile_simultaneous_use,
                vc.simultaneous_use AS card_simultaneous_use,
                r.username AS reseller_username,
                vb.batch_code
         FROM voucher_cards vc
         LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
         LEFT JOIN resellers r ON r.id = vc.reseller_id
         LEFT JOIN voucher_batches vb ON vb.id = vc.batch_id
         WHERE vc.id IN (?)`,
        [pageIds]
      );

      const [activeRows] = await this.pool.query(
        `SELECT ra.username,
                ra.framedipaddress AS last_ip,
                ra.callingstationid AS last_mac,
                COALESCE(ap.ap_ip, ra.nasipaddress) AS modem_ip,
                COALESCE(ap.ap_name, ra.calledstationid, 'Main-Gateway') AS modem_name
         FROM radacct ra
         LEFT JOIN access_points ap ON ap.match_value = ra.calledstationid
         WHERE ra.acctstoptime IS NULL AND ra.username IN (?)
         ORDER BY ra.radacctid DESC`,
        [pageUsernames]
      );

      const rowById = new Map(baseRows.map((r) => [Number(r.id), r]));
      const activeByUser = new Map();
      for (const act of activeRows) {
        if (!activeByUser.has(act.username)) {
          activeByUser.set(act.username, act);
        }
      }

      cards = pageSnapshots
        .map((snap) => {
          const row = rowById.get(snap.id);
          if (!row) return null;
          const act = activeByUser.get(snap.username);
          return {
            ...row,
            status: snap.status,
            last_ip: act?.last_ip || null,
            last_mac: act?.last_mac || null,
            modem_ip: act?.modem_ip || null,
            modem_name: act?.modem_name || null,
            is_online: snap.is_online || Boolean(act),
            used_uptime_seconds: snap.used_uptime_seconds,
            used_upload_bytes: snap.used_upload_bytes,
            used_download_bytes: snap.used_download_bytes,
            used_total_bytes: snap.used_total_bytes,
            first_used_at: snap.first_used_at,
            expires_at: snap.expires_at,
            expired_by_time: snap.expired_by_time,
            expired_by_validity: snap.expired_by_validity,
            expired_by_data: snap.expired_by_data,
            primary_expired_reason: snap.primary_expired_reason,
            effective_simultaneous_use: Number(row.card_simultaneous_use || row.profile_simultaneous_use || 1),
          };
        })
        .filter(Boolean);
    }

    return {
      count: cards.length,
      cards,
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

  async _resolveBulkTargets(actor, payload = {}) {
    let rows = [];

    if (payload.selectAllFiltered) {
      const filters = payload.filters || {};
      const snapshots = await this._fetchLiveCardSnapshots(actor, filters);
      rows = this._applyLiveStatusFilters(snapshots, filters);
      rows.sort((a, b) => b.id - a.id);
    } else {
      const uniqueUsernames = [...new Set(
        (Array.isArray(payload.usernames) ? payload.usernames : [])
          .map((u) => String(u || '').trim())
          .filter(Boolean)
      )];
      if (uniqueUsernames.length > 0) {
        for (const chunk of chunkItems(uniqueUsernames, BULK_ACTION_CHUNK_SIZE)) {
          const found = await this._fetchLiveCardSnapshots(actor, {}, { usernames: chunk });
          rows.push(...found);
        }
      }
    }

    const onlineSet = new Set();
    for (const r of rows) {
      if (r.is_online) onlineSet.add(r.username);
    }

    return { rows, onlineSet };
  }

  async previewBulkCardAction(actor, payload = {}) {
    const { rows, onlineSet } = await this._resolveBulkTargets(actor, payload);
    const breakdown = { UNUSED: 0, ACTIVE: 0, EXPIRED: 0, DISABLED: 0 };
    let onlineCount = 0;
    let nonActiveCount = 0;

    for (const r of rows) {
      if (Object.prototype.hasOwnProperty.call(breakdown, r.status)) {
        breakdown[r.status] += 1;
      }
      const isOnline = onlineSet.has(r.username);
      if (isOnline) onlineCount += 1;
      if (r.status !== 'ACTIVE' && !isOnline) nonActiveCount += 1;
    }

    return {
      total: rows.length,
      onlineCount,
      nonActiveCount,
      breakdown,
    };
  }

  async _disconnectOnlineUsernames(usernames, terminateCause = 'Admin-Bulk-Reset (CoA)') {
    if (!usernames.length) return 0;
    const activeSessions = [];
    for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
      const [rows] = await this.pool.query(
        `SELECT ra.radacctid, ra.username, ra.nasipaddress, ra.framedipaddress, ra.acctsessionid, n.secret AS nas_secret
         FROM radacct ra
         LEFT JOIN nas n ON n.nasname = ra.nasipaddress
         WHERE ra.acctstoptime IS NULL AND ra.username IN (?)`,
        [chunk]
      );
      activeSessions.push(...rows);
    }

    if (activeSessions.length === 0) return 0;

    const coaPort = process.env.MikroTik_COA_PORT || 3799;
    const defaultSecret = process.env.DEFAULT_NAS_SECRET || 'RadSecret2026!';
    await runWithConcurrency(activeSessions, 8, async (sess) => {
      const secret = sess.nas_secret || defaultSecret;
      const targetHostPort = `${sess.nasipaddress}:${coaPort}`;
      await this.sendRadclientDisconnect(targetHostPort, secret, sess.username, sess.acctsessionid, sess.framedipaddress);
    });

    const sessionIds = activeSessions.map((s) => s.radacctid);
    for (const idChunk of chunkItems(sessionIds, BULK_ACTION_CHUNK_SIZE)) {
      await this.pool.query(
        `UPDATE radacct SET acctstoptime = NOW(), acctterminatecause = ? WHERE radacctid IN (?)`,
        [terminateCause, idChunk]
      );
    }

    return activeSessions.length;
  }

  async _archiveCardsBeforeDelete(executor, usernames) {
    if (!Array.isArray(usernames) || usernames.length === 0) return;
    try {
      const [rows] = await executor.query(
        `SELECT vc.id AS original_card_id,
                vc.batch_id,
                vb.batch_code,
                vc.reseller_id,
                COALESCE(r.role, 'RESELLER') AS reseller_role,
                vc.profile_id,
                pm.name AS profile_name,
                pm.display_name AS profile_display_name,
                vc.username,
                vc.serial_number,
                COALESCE(vb.unit_price, pm.price, 0) AS unit_price,
                COALESCE(vb.unit_cost, pm.cost_price, 0) AS unit_cost,
                vc.status AS raw_status,
                vc.first_used_at,
                vc.expires_at,
                vc.created_at,
                pm.time_limit,
                pm.data_limit_mb,
                pm.validity_days,
                COALESCE(agg.session_count, 0) AS session_count,
                COALESCE(agg.open_sessions, 0) AS open_sessions,
                agg.first_session_start,
                agg.last_session_stop,
                COALESCE(agg.total_time, 0) AS total_time,
                COALESCE(agg.total_up, 0) AS total_up,
                COALESCE(agg.total_down, 0) AS total_down,
                (CASE WHEN rc_dis.username IS NOT NULL THEN 1 ELSE 0 END) AS has_reject
         FROM voucher_cards vc
         LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
         LEFT JOIN voucher_batches vb ON vb.id = vc.batch_id
         LEFT JOIN resellers r ON r.id = vc.reseller_id
         LEFT JOIN (
           SELECT username,
                  COUNT(*) AS session_count,
                  SUM(CASE WHEN acctstoptime IS NULL THEN 1 ELSE 0 END) AS open_sessions,
                  MIN(acctstarttime) AS first_session_start,
                  MAX(COALESCE(acctstoptime, acctupdatetime, acctstarttime)) AS last_session_stop,
                  COALESCE(SUM(acctsessiontime), 0) AS total_time,
                  COALESCE(SUM(acctinputoctets), 0) AS total_up,
                  COALESCE(SUM(acctoutputoctets), 0) AS total_down
           FROM radacct
           WHERE username IN (?)
           GROUP BY username
         ) agg ON agg.username = vc.username
         LEFT JOIN (
           SELECT DISTINCT username
           FROM radcheck
           WHERE attribute = 'Auth-Type' AND value = 'Reject' AND username IN (?)
         ) rc_dis ON rc_dis.username = vc.username
         WHERE vc.username IN (?)`,
        [usernames, usernames, usernames]
      );

      if (rows.length === 0) return;

      const nowMs = Date.now();
      const pad2 = (n) => String(n).padStart(2, '0');
      const formatMysqlDt = (val) => {
        if (!val) return null;
        const d = new Date(val);
        if (Number.isNaN(d.getTime())) return null;
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      };

      const values = rows.map((row) => {
        const live = computeLiveStatusFromRow(row, nowMs);
        return [
          row.original_card_id,
          row.batch_id,
          row.batch_code || null,
          row.reseller_id,
          row.reseller_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'RESELLER',
          row.profile_id,
          row.profile_name || null,
          row.profile_display_name || null,
          row.username,
          row.serial_number || null,
          Number(row.unit_price || 0),
          Number(row.unit_cost || 0),
          live.status,
          live.primary_expired_reason || null,
          formatMysqlDt(live.first_used_at),
          formatMysqlDt(live.expires_at),
          Math.max(0, Number(live.used_uptime_seconds || 0)),
          Math.max(0, Number(live.used_upload_bytes || 0)),
          Math.max(0, Number(live.used_download_bytes || 0)),
          formatMysqlDt(row.created_at),
        ];
      });

      await executor.query(
        `INSERT INTO voucher_cards_archive
          (original_card_id, batch_id, batch_code, reseller_id, reseller_role, profile_id, profile_name, profile_display_name, username, serial_number, unit_price, unit_cost, final_status, primary_expired_reason, first_used_at, expires_at, used_uptime_seconds, used_upload_bytes, used_download_bytes, card_created_at)
         VALUES ?`,
        [values]
      );
    } catch {
      // Never block deletion if archive table is unavailable or lacks privileges
    }
  }

  async executeBulkCardAction(actor, payload = {}) {
    const action = String(payload.action || '').trim();
    const resetMode = String(payload.resetMode || 'FULL_RESET').trim();
    if (!ALLOWED_BULK_ACTIONS.has(action)) {
      throw new Error('الإجراء الجماعي المطلوب غير مدعوم');
    }

    const { rows, onlineSet } = await this._resolveBulkTargets(actor, payload);
    const excludeActive = Boolean(payload.excludeActive);
    const targetRows = excludeActive
      ? rows.filter((r) => r.status !== 'ACTIVE' && !onlineSet.has(r.username))
      : rows;

    const skipped = rows.length - targetRows.length;
    if (targetRows.length === 0) {
      return {
        totalTargeted: 0,
        succeeded: 0,
        skipped,
        disconnectedOnline: 0,
        action,
        message: skipped > 0
          ? `لم يتم تنفيذ الإجراء: تم استثناء جميع الكروت المحددة (${skipped}) لأنها نشطة أو متصلة حالياً`
          : 'لا توجد كروت مطابقة لتنفيذ الإجراء عليها',
      };
    }

    const usernames = targetRows.map((r) => r.username);
    let disconnectedOnline = 0;

    if (action === 'disconnect') {
      disconnectedOnline = await this._disconnectOnlineUsernames(usernames, 'Admin-Bulk-Disconnect (CoA)');
      return {
        totalTargeted: usernames.length,
        succeeded: disconnectedOnline,
        skipped,
        disconnectedOnline,
        action,
        message: disconnectedOnline > 0
          ? `تم فصل ${disconnectedOnline} جلسة نشطة من أصل ${usernames.length} كرت محدد`
          : 'لا توجد جلسات متصلة حالياً ضمن الكروت المحددة',
      };
    }

    if (action === 'disable') {
      for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
        await this.pool.query(
          `DELETE FROM radcheck WHERE username IN (?) AND attribute = 'Auth-Type'`,
          [chunk]
        );
        const insertValues = chunk.map((u) => [u, 'Auth-Type', ':=', 'Reject']);
        await this.pool.query(
          `INSERT INTO radcheck (username, attribute, op, value) VALUES ?`,
          [insertValues]
        );
        await this.pool.query(
          `UPDATE voucher_cards SET status = 'DISABLED' WHERE username IN (?)`,
          [chunk]
        );
      }
      disconnectedOnline = await this._disconnectOnlineUsernames(usernames, 'Admin-Bulk-Disable');
      return {
        totalTargeted: usernames.length,
        succeeded: usernames.length,
        skipped,
        disconnectedOnline,
        action,
        message: `تم تعطيل ${usernames.length} كرت بنجاح` + (disconnectedOnline ? ` (وفصل ${disconnectedOnline} جلسة نشطة)` : ''),
      };
    }

    if (action === 'enable') {
      for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
        await this.pool.query(
          `DELETE FROM radcheck WHERE username IN (?) AND attribute = 'Auth-Type'`,
          [chunk]
        );
        await this.pool.query(
          `UPDATE voucher_cards
           SET status = CASE WHEN first_used_at IS NULL THEN 'UNUSED' ELSE 'ACTIVE' END
           WHERE username IN (?)`,
          [chunk]
        );
      }
      return {
        totalTargeted: usernames.length,
        succeeded: usernames.length,
        skipped,
        disconnectedOnline: 0,
        action,
        message: `تم تمكين ${usernames.length} كرت وإعادتها للعمل بنجاح`,
      };
    }

    if (action === 'reset') {
      if (resetMode === 'MAC_ONLY') {
        for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
          await this.pool.query(
            `DELETE FROM radcheck WHERE username IN (?) AND attribute = 'Calling-Station-Id'`,
            [chunk]
          );
        }
        return {
          totalTargeted: usernames.length,
          succeeded: usernames.length,
          skipped,
          disconnectedOnline: 0,
          action,
          message: `تم فك قفل الماك أدريس لـ ${usernames.length} كرت بنجاح`,
        };
      }

      if (resetMode === 'DATA_TIME') {
        for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
          await this.pool.query(
            `INSERT INTO radacct_archive SELECT * FROM radacct WHERE username IN (?) AND acctstoptime IS NOT NULL`,
            [chunk]
          ).catch(() => {});
          await this.pool.query(
            `DELETE FROM radacct WHERE username IN (?) AND acctstoptime IS NOT NULL`,
            [chunk]
          );
          await this.pool.query(
            `UPDATE voucher_cards SET status = 'ACTIVE' WHERE username IN (?) AND status = 'EXPIRED'`,
            [chunk]
          );
        }
        return {
          totalTargeted: usernames.length,
          succeeded: usernames.length,
          skipped,
          disconnectedOnline: 0,
          action,
          message: `تم تصفير استهلاك البيانات والوقت لـ ${usernames.length} كرت بنجاح`,
        };
      }

      // FULL_RESET
      disconnectedOnline = await this._disconnectOnlineUsernames(usernames, 'Admin-Bulk-Reset');
      for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
        await this.pool.query(
          `DELETE FROM radcheck WHERE username IN (?) AND attribute IN ('Calling-Station-Id', 'Auth-Type')`,
          [chunk]
        );
        await this.pool.query(
          `INSERT INTO radacct_archive SELECT * FROM radacct WHERE username IN (?)`,
          [chunk]
        ).catch(() => {});
        await this.pool.query(`DELETE FROM radacct WHERE username IN (?)`, [chunk]);
        await this.pool.query(
          `UPDATE voucher_cards SET status = 'UNUSED', first_used_at = NULL, expires_at = NULL WHERE username IN (?)`,
          [chunk]
        );
      }
      return {
        totalTargeted: usernames.length,
        succeeded: usernames.length,
        skipped,
        disconnectedOnline,
        action,
        message: `تم التصفير الشامل لـ ${usernames.length} كرت وإعادتها ككروت جديدة`,
      };
    }

    // delete
    disconnectedOnline = await this._disconnectOnlineUsernames(usernames, 'Admin-Bulk-Delete');
    for (const chunk of chunkItems(usernames, BULK_ACTION_CHUNK_SIZE)) {
      const conn = await this.pool.getConnection();
      try {
        await conn.beginTransaction();
        await this._archiveCardsBeforeDelete(conn, chunk);
        await conn.query('DELETE FROM radcheck WHERE username IN (?)', [chunk]);
        await conn.query('DELETE FROM radreply WHERE username IN (?)', [chunk]);
        await conn.query('DELETE FROM radusergroup WHERE username IN (?)', [chunk]);
        await conn.query('DELETE FROM voucher_cards WHERE username IN (?)', [chunk]);
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }

    return {
      totalTargeted: usernames.length,
      succeeded: usernames.length,
      skipped,
      disconnectedOnline,
      action,
      message:
        `تم حذف ${usernames.length} كرت نهائياً من النظام وجداول FreeRADIUS` +
        (disconnectedOnline ? ` (تم فصل ${disconnectedOnline} جلسة نشطة قبل الحذف)` : '') +
        (skipped ? ` — تم استثناء ${skipped} كرت نشط` : ''),
    };
  }

  async exportCards(actor, payload = {}) {
    const { rows } = await this._resolveBulkTargets(actor, payload);
    const cappedRows = rows.slice(0, 5000);
    if (cappedRows.length === 0) return { cards: [] };

    const snapByUser = new Map(cappedRows.map((r) => [r.username, r]));
    const cappedNames = cappedRows.map((r) => r.username);
    const metaByUser = new Map();

    for (const chunk of chunkItems(cappedNames, BULK_ACTION_CHUNK_SIZE)) {
      const [found] = await this.pool.query(
        `SELECT vc.username, vc.cleartext_password, vc.serial_number,
                pm.name AS profile_name, pm.display_name AS profile_display_name,
                vb.batch_code, r.username AS reseller_username,
                vc.created_at
         FROM voucher_cards vc
         LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
         LEFT JOIN voucher_batches vb ON vb.id = vc.batch_id
         LEFT JOIN resellers r ON r.id = vc.reseller_id
         WHERE vc.username IN (?)`,
        [chunk]
      );
      for (const row of found) {
        metaByUser.set(row.username, row);
      }
    }

    const exported = [];
    for (const username of cappedNames) {
      const meta = metaByUser.get(username);
      const snap = snapByUser.get(username);
      if (!meta || !snap) continue;
      exported.push({
        ...meta,
        status: snap.status,
        first_used_at: snap.first_used_at,
        expires_at: snap.expires_at,
      });
    }
    return { cards: exported };
  }

  // --- Active Sessions (Live CoA) ---
  async getActiveSessions(actor, search = '') {
    const isSuper = actor.role === 'SUPER_ADMIN';
    const conditions = ['ra.acctstoptime IS NULL'];
    const params = [];

    if (!isSuper) {
      conditions.push('vc.reseller_id = ?');
      params.push(actor.id);
    }

    if (search) {
      const term = `%${search}%`;
      conditions.push('(ra.username LIKE ? OR ra.framedipaddress LIKE ? OR ra.callingstationid LIKE ? OR ra.nasipaddress LIKE ?)');
      params.push(term, term, term, term);
    }

    const sql = `
      SELECT ra.radacctid, ra.acctsessionid, ra.username, ra.nasipaddress,
             ra.framedipaddress, ra.callingstationid, ra.calledstationid,
             ra.acctstarttime, ra.acctsessiontime,
             COALESCE(ra.acctinputoctets, 0) AS acctinputoctets,
             COALESCE(ra.acctoutputoctets, 0) AS acctoutputoctets,
             (COALESCE(ra.acctinputoctets, 0) + COALESCE(ra.acctoutputoctets, 0)) AS total_bytes,
             COALESCE(ap.ap_ip, ra.nasipaddress) AS modem_ip,
             COALESCE(ap.ap_name, ra.calledstationid, 'Hotspot-AP') AS modem_name,
             COALESCE(vc.status, 'ACTIVE') AS card_status,
             n.secret AS nas_secret
      FROM radacct ra
      INNER JOIN voucher_cards vc ON vc.username = ra.username
      LEFT JOIN access_points ap ON ap.match_value = ra.calledstationid
      LEFT JOIN nas n ON n.nasname = ra.nasipaddress
      WHERE ${conditions.join(' AND ')}
      ORDER BY ra.acctstarttime DESC LIMIT 500
    `;

    const [rows] = await this.pool.query(sql, params);
    return { count: rows.length, sessions: rows };
  }

  // --- Card Details (MikroTik User Manager Style) ---
  async getCardDetails(username) {
    const [cards] = await this.pool.query(
      `SELECT vc.*,
              pm.name AS profile_name,
              pm.display_name AS profile_display_name,
              pm.speed_limit,
              pm.time_limit,
              pm.data_limit_mb,
              pm.validity_days,
              pm.simultaneous_use AS profile_simultaneous_use,
              pm.price,
              r.username AS reseller_username
       FROM voucher_cards vc
       LEFT JOIN profiles_meta pm ON pm.id = vc.profile_id
       LEFT JOIN resellers r ON r.id = vc.reseller_id
       WHERE vc.username = ? LIMIT 1`,
      [username]
    );

    if (cards.length === 0) {
      throw new Error('الكرت غير موجود في قاعدة البيانات');
    }

    const card = cards[0];

    const [history] = await this.pool.query(
      `SELECT ra.*, COALESCE(ap.ap_ip, ra.nasipaddress) AS modem_ip, COALESCE(ap.ap_name, ra.calledstationid) AS modem_name
       FROM radacct ra
       LEFT JOIN access_points ap ON ap.match_value = ra.calledstationid
       WHERE ra.username = ?
       ORDER BY ra.radacctid DESC LIMIT 50`,
      [username]
    );

    const active = history.find((s) => s.acctstoptime === null) || null;
    const latest = active || history[0] || null;
    const isOnline = Boolean(active);

    const [callerIdCheck] = await this.pool.query(
      `SELECT value FROM radcheck WHERE username = ? AND attribute = 'Calling-Station-Id' LIMIT 1`,
      [username]
    );
    const [disabledCheck] = await this.pool.query(
      `SELECT value FROM radcheck WHERE username = ? AND attribute = 'Auth-Type' AND value = 'Reject' LIMIT 1`,
      [username]
    );
    const [customRateRow] = await this.pool.query(
      `SELECT value FROM radreply WHERE username = ? AND attribute = 'Mikrotik-Rate-Limit' LIMIT 1`,
      [username]
    );
    const [simCheckRow] = await this.pool.query(
      `SELECT value FROM radcheck WHERE username = ? AND attribute = 'Simultaneous-Use' LIMIT 1`,
      [username]
    );

    const [totals] = await this.pool.query(
      `SELECT COUNT(*) AS session_count,
              SUM(CASE WHEN acctstoptime IS NULL THEN 1 ELSE 0 END) AS active_sessions_count,
              COALESCE(SUM(acctinputoctets), 0) AS up,
              COALESCE(SUM(acctoutputoctets), 0) AS down,
              COALESCE(SUM(acctsessiontime), 0) AS secs,
              MIN(acctstarttime) AS first_start,
              MAX(COALESCE(acctstoptime, acctupdatetime, acctstarttime)) AS last_stop
       FROM radacct WHERE username = ?`,
      [username]
    );

    const live = computeLiveStatusFromRow({
      raw_status: card.status,
      has_reject: disabledCheck.length > 0 ? 1 : 0,
      first_used_at: card.first_used_at,
      expires_at: card.expires_at,
      created_at: card.created_at,
      time_limit: card.time_limit,
      data_limit_mb: card.data_limit_mb,
      validity_days: card.validity_days,
      session_count: totals[0]?.session_count || 0,
      open_sessions: isOnline ? 1 : 0,
      first_session_start: totals[0]?.first_start || null,
      last_session_stop: totals[0]?.last_stop || null,
      total_time: totals[0]?.secs || 0,
      total_up: totals[0]?.up || 0,
      total_down: totals[0]?.down || 0,
    });

    const totalQuotaBytes = card.data_limit_mb ? Number(card.data_limit_mb) * 1048576 : null;
    const remainingBytes = totalQuotaBytes !== null ? Math.max(0, totalQuotaBytes - live.used_total_bytes) : null;

    const [profiles] = await this.pool.query('SELECT * FROM profiles_meta WHERE is_active = 1 ORDER BY price ASC');

    const profileSim = Number(card.profile_simultaneous_use || 1) || 1;
    const rawCustomSim = simCheckRow[0]?.value ? Number(simCheckRow[0].value) : (card.simultaneous_use ? Number(card.simultaneous_use) : null);
    const customSim = rawCustomSim && rawCustomSim > 0 ? rawCustomSim : null;
    const effectiveSim = customSim || profileSim;

    return {
      card: {
        ...card,
        status: live.status,
        expired_by_time: live.expired_by_time,
        expired_by_validity: live.expired_by_validity,
        expired_by_data: live.expired_by_data,
        primary_expired_reason: live.primary_expired_reason,
        profile_simultaneous_use: profileSim,
        custom_simultaneous_use: customSim,
        effective_simultaneous_use: effectiveSim,
        active_sessions_count: Number(totals[0]?.active_sessions_count || 0),
        speed_limit: customRateRow[0]?.value || card.speed_limit || '',
        first_used_at: live.first_used_at,
        expires_at: live.expires_at,
        is_online: isOnline,
        bound_mac: callerIdCheck[0]?.value || null,
        last_ip: latest?.framedipaddress || 'غير معروف',
        last_mac: latest?.callingstationid || callerIdCheck[0]?.value || 'غير معروف',
        modem_ip: latest?.modem_ip || 'لم يتصل بعد',
        modem_name: latest?.modem_name || '-',
        used_upload_bytes: live.used_upload_bytes,
        used_download_bytes: live.used_download_bytes,
        used_total_bytes: live.used_total_bytes,
        remaining_bytes: remainingBytes,
        used_uptime_seconds: live.used_uptime_seconds,
        remaining_seconds: card.time_limit ? Math.max(0, card.time_limit - live.used_uptime_seconds) : null,
        last_seen: isOnline ? 'متصل الآن (Active)' : (latest?.acctstoptime ? new Date(latest.acctstoptime).toLocaleString('en-US') : 'لم يتصل بعد'),
      },
      sessions: history,
      availableProfiles: profiles,
    };
  }

  // --- Save / Update Card Details ---
  async updateCardDetails(oldUsername, body) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      const newUsername = String(body.username || oldUsername).trim();
      if (!newUsername) throw new Error('اسم المستخدم لا يمكن أن يكون فارغاً');

      const newPassword = String(body.cleartext_password || '').trim();
      const boundMac = String(body.bound_mac || '').trim();
      const customRate = String(body.custom_rate_limit || '').trim();
      const isDisabled = Boolean(body.is_disabled);
      const profileId = Number(body.profile_id);

      if (newUsername !== oldUsername) {
        const [dup] = await conn.query('SELECT id FROM voucher_cards WHERE username = ?', [newUsername]);
        const [dupRc] = await conn.query('SELECT username FROM radcheck WHERE username = ? LIMIT 1', [newUsername]);
        if (dup.length > 0 || dupRc.length > 0) throw new Error('اسم المستخدم الجديد مستخدم بالفعل');
      }

      const [existingCardRows] = await conn.query(
        'SELECT profile_id, simultaneous_use FROM voucher_cards WHERE username = ? LIMIT 1',
        [oldUsername]
      );
      if (existingCardRows.length === 0) throw new Error('الكرت غير موجود');
      const effectiveProfileId = profileId || Number(existingCardRows[0].profile_id);
      const [effectiveProfRows] = await conn.query(
        'SELECT name, simultaneous_use FROM profiles_meta WHERE id = ? LIMIT 1',
        [effectiveProfileId]
      );
      const effectiveProfileSimUse = Number(effectiveProfRows[0]?.simultaneous_use || 1) || 1;

      if (newPassword) {
        await conn.query(
          `UPDATE radcheck SET value = ? WHERE username = ? AND attribute = 'Cleartext-Password'`,
          [newPassword, oldUsername]
        );
      }

      // Per-card rate limit override in `radreply`
      await conn.query(`DELETE FROM radreply WHERE username = ? AND attribute = 'Mikrotik-Rate-Limit'`, [oldUsername]);
      if (customRate) {
        const [prof] = await conn.query('SELECT speed_limit FROM profiles_meta WHERE id = ?', [effectiveProfileId || 0]);
        if (!prof[0] || String(prof[0].speed_limit || '').trim() !== customRate) {
          await conn.query(
            `INSERT INTO radreply (username, attribute, op, value) VALUES (?, 'Mikrotik-Rate-Limit', ':=', ?)`,
            [oldUsername, customRate]
          );
        }
      }

      // MAC Binding in radcheck
      await conn.query(`DELETE FROM radcheck WHERE username = ? AND attribute = 'Calling-Station-Id'`, [oldUsername]);
      if (boundMac) {
        await conn.query(
          `INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Calling-Station-Id', ':=', ?)`,
          [oldUsername, boundMac]
        );
      }

      // Disable / Enable in radcheck
      await conn.query(`DELETE FROM radcheck WHERE username = ? AND attribute = 'Auth-Type'`, [oldUsername]);
      if (isDisabled) {
        await conn.query(
          `INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Auth-Type', ':=', 'Reject')`,
          [oldUsername]
        );
      }

      if (profileId && effectiveProfRows.length > 0) {
        await conn.query(
          `UPDATE radusergroup SET groupname = ? WHERE username = ? AND groupname NOT LIKE '__sim_use_%'`,
          [effectiveProfRows[0].name, oldUsername]
        );
      }

      let nextSimUse = existingCardRows[0].simultaneous_use ?? null;
      if (body.simultaneous_use !== undefined) {
        nextSimUse = await this._applyCardSimultaneousUse(conn, oldUsername, body.simultaneous_use, effectiveProfileSimUse);
      }

      await conn.query(
        `UPDATE voucher_cards
         SET profile_id = COALESCE(?, profile_id),
             cleartext_password = COALESCE(?, cleartext_password),
             status = CASE WHEN ? = 1 THEN 'DISABLED' WHEN status = 'DISABLED' AND ? = 0 THEN IF(first_used_at IS NULL, 'UNUSED', 'ACTIVE') ELSE status END,
             notes = ?,
             simultaneous_use = ?
         WHERE username = ?`,
        [profileId || null, newPassword || null, isDisabled ? 1 : 0, isDisabled ? 1 : 0, body.notes || '', nextSimUse, oldUsername]
      );

      if (newUsername !== oldUsername) {
        await conn.query('UPDATE radcheck SET username = ? WHERE username = ?', [newUsername, oldUsername]);
        await conn.query('UPDATE radreply SET username = ? WHERE username = ?', [newUsername, oldUsername]);
        await conn.query('UPDATE radusergroup SET username = ? WHERE username = ?', [newUsername, oldUsername]);
        await conn.query('UPDATE radacct SET username = ? WHERE username = ?', [newUsername, oldUsername]);
        await conn.query('UPDATE voucher_cards SET username = ? WHERE username = ?', [newUsername, oldUsername]);
      }

      await conn.commit();
      return this.getCardDetails(newUsername);
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  // --- Execute Card Actions (Disconnect, Disable, Enable, Reset, Delete) ---
  async executeCardAction(username, action, resetMode = 'FULL_RESET') {
    if (action === 'disconnect') {
      const [sessions] = await this.pool.query(
        `SELECT ra.radacctid, ra.nasipaddress, ra.framedipaddress, ra.acctsessionid, n.secret AS nas_secret
         FROM radacct ra
         LEFT JOIN nas n ON n.nasname = ra.nasipaddress
         WHERE ra.username = ? AND ra.acctstoptime IS NULL LIMIT 1`,
        [username]
      );

      if (sessions.length === 0) {
        throw new Error(`المشترك (${username}) غير متصل حالياً`);
      }

      const sess = sessions[0];
      const nasSecret = sess.nas_secret || process.env.DEFAULT_NAS_SECRET || 'RadSecret2026!';
      const targetHostPort = `${sess.nasipaddress}:${process.env.MikroTik_COA_PORT || 3799}`;

      const coaResult = await this.sendRadclientDisconnect(targetHostPort, nasSecret, username, sess.acctsessionid, sess.framedipaddress);

      await this.pool.query(
        `UPDATE radacct SET acctstoptime = NOW(), acctterminatecause = 'Admin-Reset (CoA)' WHERE radacctid = ?`,
        [sess.radacctid]
      );

      return { message: `تم فصل جلسة المشترك (${username}) عبر CoA/PoD (${coaResult})` };
    }

    if (action === 'disable') {
      await this.pool.query(`DELETE FROM radcheck WHERE username = ? AND attribute = 'Auth-Type'`, [username]);
      await this.pool.query(
        `INSERT INTO radcheck (username, attribute, op, value) VALUES (?, 'Auth-Type', ':=', 'Reject')`,
        [username]
      );
      await this.pool.query(`UPDATE voucher_cards SET status = 'DISABLED' WHERE username = ?`, [username]);
      try { await this.executeCardAction(username, 'disconnect'); } catch {}
      return { message: `تم تعطيل الكرت (${username}) في radcheck وفصل جلسته` };
    }

    if (action === 'enable') {
      await this.pool.query(`DELETE FROM radcheck WHERE username = ? AND attribute = 'Auth-Type'`, [username]);
      await this.pool.query(
        `UPDATE voucher_cards
         SET status = CASE WHEN first_used_at IS NULL THEN 'UNUSED' ELSE 'ACTIVE' END
         WHERE username = ?`,
        [username]
      );
      return { message: `تم تمكين الكرت (${username}) وإعادته للعمل` };
    }

    if (action === 'reset') {
      if (resetMode === 'MAC_ONLY') {
        await this.pool.query(`DELETE FROM radcheck WHERE username = ? AND attribute = 'Calling-Station-Id'`, [username]);
        return { message: `تم فك قفل الماك أدريس للكرت (${username}) بنجاح` };
      }

      if (resetMode === 'DATA_TIME') {
        await this.pool.query(`INSERT INTO radacct_archive SELECT * FROM radacct WHERE username = ? AND acctstoptime IS NOT NULL`, [username]).catch(() => {});
        await this.pool.query(`DELETE FROM radacct WHERE username = ? AND acctstoptime IS NOT NULL`, [username]);
        await this.pool.query(`UPDATE voucher_cards SET status = 'ACTIVE' WHERE username = ? AND status = 'EXPIRED'`, [username]);
        return { message: `تم تصفير استهلاك البيانات والوقت للكرت (${username})` };
      }

      await this.pool.query(`DELETE FROM radcheck WHERE username = ? AND attribute IN ('Calling-Station-Id', 'Auth-Type')`, [username]);
      await this.pool.query(`INSERT INTO radacct_archive SELECT * FROM radacct WHERE username = ?`, [username]).catch(() => {});
      await this.pool.query(`DELETE FROM radacct WHERE username = ?`, [username]);
      await this.pool.query(
        `UPDATE voucher_cards SET status = 'UNUSED', first_used_at = NULL, expires_at = NULL WHERE username = ?`,
        [username]
      );
      return { message: `تم التصفير الشامل للكرت (${username}) وإعادته ككرت جديد غير مستخدم` };
    }

    if (action === 'delete') {
      try { await this.executeCardAction(username, 'disconnect'); } catch {}
      await this._archiveCardsBeforeDelete(this.pool, [username]);
      await this.pool.query('DELETE FROM radcheck WHERE username = ?', [username]);
      await this.pool.query('DELETE FROM radreply WHERE username = ?', [username]);
      await this.pool.query('DELETE FROM radusergroup WHERE username = ?', [username]);
      await this.pool.query('DELETE FROM voucher_cards WHERE username = ?', [username]);
      return { message: `تم حذف الكرت (${username}) نهائياً من قاعدة البيانات وجداول FreeRADIUS` };
    }

    throw new Error('إجراء غير مدعوم');
  }

  sendRadclientDisconnect(targetHostPort, secret, username, sessionId, ip) {
    return new Promise((resolve) => {
      const child = spawn('radclient', ['-x', '-r', '2', '-t', '2', targetHostPort, 'disconnect', secret]);
      const payload = [
        `User-Name = "${username}"`,
        sessionId ? `Acct-Session-Id = "${sessionId}"` : '',
        ip ? `Framed-IP-Address = ${ip}` : '',
      ].filter(Boolean).join('\n') + '\n';

      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => {
        if (out.includes('Disconnect-ACK')) resolve('Disconnect-ACK');
        else if (code === 0) resolve('Sent');
        else resolve('Closed in DB');
      });
      child.on('error', () => resolve('Closed in DB'));
      child.stdin.write(payload);
      child.stdin.end();
    });
  }

  // --- Profiles Management (`profiles_meta` + `radgroupreply` + `radgroupcheck`) ---
  _normalizeProfileDto(dto) {
    const name = String(dto.name || '').trim();
    if (!name) throw new Error('الاسم البرمجي للباقة مطلوب');

    const displayName = String(dto.displayName ?? dto.display_name ?? '').trim() || name;
    const price = Number(dto.price || 0);
    const costPrice = Number(dto.costPrice ?? dto.cost_price ?? 0);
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
      price,
      costPrice,
      speedLimit,
      timeLimit,
      dataLimitMb,
      validityDays,
      simultaneousUse,
      portLimit,
    };
  }

  async _syncProfileRadiusTables(conn, p) {
    await conn.query('DELETE FROM radgroupreply WHERE groupname = ?', [p.name]);
    await conn.query('DELETE FROM radgroupcheck WHERE groupname = ?', [p.name]);

    const replies = [
      [p.name, 'Port-Limit', '=', String(p.portLimit)],
      [p.name, 'Acct-Interim-Interval', ':=', '60'],
      [p.name, 'Fall-Through', '=', 'Yes'],
    ];
    // Only sync Mikrotik-Rate-Limit when a speed is explicitly specified; empty lets MikroTik Queues handle speed
    if (p.speedLimit) {
      replies.unshift([p.name, 'Mikrotik-Rate-Limit', '=', p.speedLimit]);
    }
    if (p.timeLimit && p.timeLimit > 0) {
      replies.push([p.name, 'Session-Timeout', ':=', String(p.timeLimit)]);
    }
    if (p.dataLimitMb && p.dataLimitMb > 0) {
      const FOUR_GIB = 4294967296n; // 2^32 threshold for MikroTik 32-bit attribute split
      const totalBytes = BigInt(p.dataLimitMb) * 1048576n; // 1024 * 1024
      const gigawords = totalBytes / FOUR_GIB;
      const lowBytes = totalBytes % FOUR_GIB;
      replies.push([p.name, 'Mikrotik-Total-Limit', ':=', lowBytes.toString()]);
      if (gigawords > 0n) {
        replies.push([p.name, 'Mikrotik-Total-Limit-Gigawords', ':=', gigawords.toString()]);
      }
    }
    const rPh = replies.map(() => '(?, ?, ?, ?)').join(',');
    await conn.query(`INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ${rPh}`, replies.flat());

    const checks = [[p.name, 'Simultaneous-Use', ':=', String(p.simultaneousUse)]];
    if (p.timeLimit && p.timeLimit > 0) {
      checks.push([p.name, 'Max-All-Session', ':=', String(p.timeLimit)]);
    }
    const cPh = checks.map(() => '(?, ?, ?, ?)').join(',');
    await conn.query(`INSERT INTO radgroupcheck (groupname, attribute, op, value) VALUES ${cPh}`, checks.flat());
  }

  async getProfiles() {
    const [profiles] = await this.pool.query(
      `SELECT pm.*,
              (SELECT COUNT(*) FROM voucher_cards vc WHERE vc.profile_id = pm.id) AS cards_count
       FROM profiles_meta pm
       WHERE pm.is_active = 1
       ORDER BY pm.price ASC`
    );
    const [reply] = await this.pool.query('SELECT * FROM radgroupreply');
    const [check] = await this.pool.query('SELECT * FROM radgroupcheck');
    return profiles.map((p) => ({
      ...p,
      cards_count: Number(p.cards_count || 0),
      radgroupreply: reply.filter((r) => r.groupname === p.name),
      radgroupcheck: check.filter((c) => c.groupname === p.name),
    }));
  }

  async createProfile(dto) {
    const p = this._normalizeProfileDto(dto);
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      // profiles_meta.speed_limit is NOT NULL in schema, so store '' when omitted (never '2M/2M')
      const [res] = await conn.query(
        `INSERT INTO profiles_meta
          (name, display_name, price, cost_price, speed_limit, time_limit, data_limit_mb, validity_days, simultaneous_use, port_limit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          p.name,
          p.displayName,
          p.price,
          p.costPrice,
          p.speedLimit,
          p.timeLimit,
          p.dataLimitMb,
          p.validityDays,
          p.simultaneousUse,
          p.portLimit,
        ]
      );

      await this._syncProfileRadiusTables(conn, p);

      await conn.commit();
      return {
        id: res.insertId,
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
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async updateProfile(id, dto) {
    const profileId = Number(id);
    if (!profileId) throw new Error('معرّف الباقة غير صالح');
    const p = this._normalizeProfileDto(dto);

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      const [existingRows] = await conn.query('SELECT * FROM profiles_meta WHERE id = ? FOR UPDATE', [profileId]);
      if (existingRows.length === 0) throw new Error('الباقة غير موجودة');
      const oldName = existingRows[0].name;

      if (p.name !== oldName) {
        const [dup] = await conn.query('SELECT id FROM profiles_meta WHERE name = ? AND id <> ?', [p.name, profileId]);
        if (dup.length > 0) throw new Error('الاسم البرمجي للباقة مستخدم بالفعل لباقة أخرى');
      }

      await conn.query(
        `UPDATE profiles_meta
         SET name = ?, display_name = ?, price = ?, cost_price = ?, speed_limit = ?,
             time_limit = ?, data_limit_mb = ?, validity_days = ?, simultaneous_use = ?, port_limit = ?
         WHERE id = ?`,
        [
          p.name,
          p.displayName,
          p.price,
          p.costPrice,
          p.speedLimit,
          p.timeLimit,
          p.dataLimitMb,
          p.validityDays,
          p.simultaneousUse,
          p.portLimit,
          profileId,
        ]
      );

      if (p.name !== oldName) {
        await conn.query('UPDATE radusergroup SET groupname = ? WHERE groupname = ?', [p.name, oldName]);
        await conn.query('DELETE FROM radgroupreply WHERE groupname = ?', [oldName]);
        await conn.query('DELETE FROM radgroupcheck WHERE groupname = ?', [oldName]);
      }

      await this._syncProfileRadiusTables(conn, p);

      await conn.commit();
      return {
        id: profileId,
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
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async deleteProfile(id) {
    const profileId = Number(id);
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT name FROM profiles_meta WHERE id = ? FOR UPDATE', [profileId]);
      if (rows.length === 0) throw new Error('الباقة غير موجودة');
      const groupname = rows[0].name;

      const [usedCards] = await conn.query('SELECT COUNT(*) AS cnt FROM voucher_cards WHERE profile_id = ?', [profileId]);
      const cardsCount = Number(usedCards[0]?.cnt || 0);
      if (cardsCount > 0) {
        throw new Error(`لا يمكن حذف هذه الباقة لوجود ${cardsCount} كرت مرتبط بها. استخدم زر "تعديل" لتحديث الباقة بأمان دون التأثير على الكروت.`);
      }

      const [usedBatches] = await conn.query('SELECT COUNT(*) AS cnt FROM voucher_batches WHERE profile_id = ?', [profileId]);
      const batchesCount = Number(usedBatches[0]?.cnt || 0);
      if (batchesCount > 0) {
        throw new Error(`لا يمكن حذف هذه الباقة لوجود ${batchesCount} دفعة مرتبطة بها. يمكنك تعديل الباقة مباشرة بدلاً من حذفها.`);
      }

      await conn.query('DELETE FROM profiles_meta WHERE id = ?', [profileId]);
      await conn.query('DELETE FROM radgroupreply WHERE groupname = ?', [groupname]);
      await conn.query('DELETE FROM radgroupcheck WHERE groupname = ?', [groupname]);

      await conn.commit();
      return { success: true };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  // --- Resellers & Financial Ledger ---
  async getResellers(actor) {
    if (actor.role !== 'SUPER_ADMIN') {
      const [resellers] = await this.pool.query(
        'SELECT id, name, username, role, phone, balance, credit_limit, is_active, created_at FROM resellers WHERE id = ?',
        [actor.id]
      );
      const [transactions] = await this.pool.query(
        `SELECT rt.*, r.name AS reseller_name
         FROM reseller_transactions rt
         LEFT JOIN resellers r ON r.id = rt.reseller_id
         WHERE rt.reseller_id = ?
         ORDER BY rt.id DESC LIMIT 30`,
        [actor.id]
      );
      return { resellers, transactions };
    }

    const [resellers] = await this.pool.query(
      'SELECT id, name, username, role, phone, balance, credit_limit, is_active, created_at FROM resellers ORDER BY id ASC'
    );
    const [transactions] = await this.pool.query(
      `SELECT rt.*, r.name AS reseller_name
       FROM reseller_transactions rt
       LEFT JOIN resellers r ON r.id = rt.reseller_id
       ORDER BY rt.id DESC LIMIT 40`
    );
    return { resellers, transactions };
  }

  async createReseller(body) {
    const name = String(body.name || '').trim();
    const username = String(body.username || '').trim();
    if (!name || !username) throw new Error('اسم الموزع واسم الدخول مطلوبان');

    const passwordHash = hashPassword(body.password || '123456');
    const [res] = await this.pool.query(
      `INSERT INTO resellers (name, username, password_hash, role, phone, balance, credit_limit, is_active)
       VALUES (?, ?, ?, 'RESELLER', ?, ?, ?, 1)`,
      [name, username, passwordHash, body.phone || '', Number(body.balance || 0), Number(body.credit_limit || 0)]
    );
    return { id: res.insertId, name, username, role: 'RESELLER', balance: Number(body.balance || 0) };
  }

  async topupReseller(resellerId, body) {
    const amount = Number(body.amount || 0);
    if (amount <= 0) throw new Error('مبلغ الشحن يجب أن يكون أكبر من صفر');

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT * FROM resellers WHERE id = ? FOR UPDATE', [resellerId]);
      if (rows.length === 0) throw new Error('الموزع غير موجود');
      const r = rows[0];
      const before = Number(r.balance);
      const after = Number((before + amount).toFixed(2));

      await conn.query('UPDATE resellers SET balance = ? WHERE id = ?', [after, resellerId]);
      await conn.query(
        `INSERT INTO reseller_transactions (reseller_id, type, amount, balance_before, balance_after, description)
         VALUES (?, 'DEPOSIT', ?, ?, ?, ?)`,
        [resellerId, amount, before, after, body.description || 'إيداع رصيد مباشر من الإدارة']
      );

      await conn.commit();
      return { ...r, balance: after };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  // --- NAS Routers & Access Points Management ---
  async getRadiusInspector() {
    const [nas] = await this.pool.query('SELECT * FROM nas ORDER BY id ASC');
    let accessPoints = [];
    try {
      const [apRows] = await this.pool.query('SELECT * FROM access_points ORDER BY id ASC');
      accessPoints = apRows;
    } catch {
      accessPoints = [];
    }
    const [radcheck] = await this.pool.query('SELECT * FROM radcheck ORDER BY id DESC LIMIT 25');
    const [radusergroup] = await this.pool.query('SELECT * FROM radusergroup ORDER BY id DESC LIMIT 25');
    const [reply] = await this.pool.query('SELECT * FROM radgroupreply');
    const [check] = await this.pool.query('SELECT * FROM radgroupcheck');
    return {
      nas,
      accessPoints,
      radcheckSample: radcheck,
      radusergroupSample: radusergroup,
      radgroupreply: reply,
      radgroupcheck: check,
    };
  }

  async addNas(body) {
    const nasname = String(body.nasname || '').trim();
    const shortname = String(body.shortname || '').trim();
    const secret = String(body.secret || '').trim();
    if (!nasname || !secret) throw new Error('IP الراوتر (nasname) وكلمة السر (Secret) مطلوبان');

    const [res] = await this.pool.query(
      `INSERT INTO nas (nasname, shortname, type, secret, description)
       VALUES (?, ?, 'other', ?, ?)
       ON DUPLICATE KEY UPDATE shortname = VALUES(shortname), secret = VALUES(secret), description = VALUES(description)`,
      [nasname, shortname || nasname, secret, body.description || 'MikroTik Hotspot Router']
    );
    return { id: res.insertId, nasname, shortname, secret };
  }

  async deleteNas(id) {
    await this.pool.query('DELETE FROM nas WHERE id = ?', [Number(id)]);
    return { success: true };
  }

  async addAccessPoint(body) {
    const matchValue = String(body.match_value || '').trim();
    const apIp = String(body.ap_ip || '').trim();
    const apName = String(body.ap_name || '').trim();
    if (!matchValue || !apIp) throw new Error('اسم السيرفر/المنفذ (Called-Station-Id) و IP المودم مطلوبان');

    const [res] = await this.pool.query(
      `INSERT INTO access_points (nas_ip, match_type, match_value, ap_ip, ap_name)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ap_ip = VALUES(ap_ip), ap_name = VALUES(ap_name)`,
      [body.nas_ip || null, body.match_type || 'CALLED_STATION_ID', matchValue, apIp, apName || matchValue]
    );
    return { id: res.insertId, match_value: matchValue, ap_ip: apIp, ap_name: apName };
  }

  async deleteAccessPoint(id) {
    await this.pool.query('DELETE FROM access_points WHERE id = ?', [Number(id)]);
    return { success: true };
  }

  // --- Voucher Print Templates CRUD ---
  _formatTemplateRow(row) {
    if (!row) return null;
    let layout;
    try {
      layout = typeof row.layout_json === 'string' ? JSON.parse(row.layout_json) : row.layout_json;
    } catch {
      layout = createDefaultTemplateLayout(row.mode || 'IMAGE_OVERLAY');
    }
    return {
      id: row.id,
      name: row.name,
      mode: row.mode,
      image_path: row.image_path || null,
      image_width: row.image_width ? Number(row.image_width) : null,
      image_height: row.image_height ? Number(row.image_height) : null,
      layout,
      default_profile_id: row.default_profile_id ? Number(row.default_profile_id) : null,
      profile_display_name: row.profile_display_name || null,
      reseller_id: row.reseller_id ? Number(row.reseller_id) : null,
      reseller_name: row.reseller_name || null,
      is_default: Boolean(row.is_default),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  async getTemplates(actor) {
    const isSuper = actor?.role === 'SUPER_ADMIN';
    const params = [];
    let whereSql = '';
    if (!isSuper) {
      whereSql = 'WHERE vt.reseller_id IS NULL OR vt.reseller_id = ?';
      params.push(actor.id);
    }

    const [rows] = await this.pool.query(
      `SELECT vt.*, pm.display_name AS profile_display_name, r.name AS reseller_name
       FROM voucher_templates vt
       LEFT JOIN profiles_meta pm ON pm.id = vt.default_profile_id
       LEFT JOIN resellers r ON r.id = vt.reseller_id
       ${whereSql}
       ORDER BY vt.is_default DESC, vt.id DESC`,
      params
    );
    return rows.map((r) => this._formatTemplateRow(r));
  }

  async getTemplateById(id, actor) {
    const [rows] = await this.pool.query(
      `SELECT vt.*, pm.display_name AS profile_display_name, r.name AS reseller_name
       FROM voucher_templates vt
       LEFT JOIN profiles_meta pm ON pm.id = vt.default_profile_id
       LEFT JOIN resellers r ON r.id = vt.reseller_id
       WHERE vt.id = ?`,
      [Number(id)]
    );
    if (rows.length === 0) {
      throw makeError('القالب غير موجود', 404);
    }
    const row = rows[0];
    if (actor?.role !== 'SUPER_ADMIN' && row.reseller_id !== null && Number(row.reseller_id) !== Number(actor.id)) {
      throw makeError('غير مصرح لك بالوصول إلى هذا القالب', 403);
    }
    return this._formatTemplateRow(row);
  }

  async createTemplate(data, actor) {
    const name = String(data.name || '').trim();
    if (!name) throw makeError('اسم القالب مطلوب', 400);

    const mode = data.mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY';
    const layoutObj =
      data.layout && typeof data.layout === 'object' ? data.layout : createDefaultTemplateLayout(mode);
    const defaultProfileId =
      data.default_profile_id && Number(data.default_profile_id) > 0 ? Number(data.default_profile_id) : null;

    const isSuper = actor?.role === 'SUPER_ADMIN';
    const resellerId = isSuper
      ? data.reseller_id && Number(data.reseller_id) > 0
        ? Number(data.reseller_id)
        : null
      : Number(actor.id);
    const isDefault = isSuper && data.is_default ? 1 : 0;

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      if (isDefault === 1) {
        await conn.query('UPDATE voucher_templates SET is_default = 0 WHERE reseller_id IS NULL');
      }
      if (defaultProfileId !== null) {
        if (resellerId === null) {
          await conn.query(
            'UPDATE voucher_templates SET default_profile_id = NULL WHERE default_profile_id = ? AND reseller_id IS NULL',
            [defaultProfileId]
          );
        } else {
          await conn.query(
            'UPDATE voucher_templates SET default_profile_id = NULL WHERE default_profile_id = ? AND reseller_id = ?',
            [defaultProfileId, resellerId]
          );
        }
      }

      const [res] = await conn.query(
        `INSERT INTO voucher_templates
          (name, mode, image_path, image_width, image_height, layout_json, default_profile_id, reseller_id, is_default)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          name,
          mode,
          data.image_path || null,
          data.image_width ? Number(data.image_width) : null,
          data.image_height ? Number(data.image_height) : null,
          JSON.stringify(layoutObj),
          defaultProfileId,
          resellerId,
          isDefault,
        ]
      );

      await conn.commit();
      return await this.getTemplateById(res.insertId, actor);
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async updateTemplate(id, data, actor) {
    const [rows] = await this.pool.query('SELECT * FROM voucher_templates WHERE id = ?', [Number(id)]);
    if (rows.length === 0) throw makeError('القالب غير موجود', 404);
    const existing = rows[0];

    const isSuper = actor?.role === 'SUPER_ADMIN';
    if (!isSuper && (existing.reseller_id === null || Number(existing.reseller_id) !== Number(actor.id))) {
      throw makeError('غير مصرح لك بتعديل هذا القالب', 403);
    }

    const name = data.name !== undefined ? String(data.name).trim() : existing.name;
    if (!name) throw makeError('اسم القالب مطلوب', 400);

    const mode = data.mode !== undefined
      ? (data.mode === 'CLASSIC_CARD' ? 'CLASSIC_CARD' : 'IMAGE_OVERLAY')
      : existing.mode;
    const nextImagePath = data.image_path !== undefined ? (data.image_path || null) : existing.image_path;
    const previousImagePath =
      existing.image_path && nextImagePath !== existing.image_path ? existing.image_path : null;
    const nextImageWidth = data.image_width !== undefined
      ? (data.image_width ? Number(data.image_width) : null)
      : existing.image_width;
    const nextImageHeight = data.image_height !== undefined
      ? (data.image_height ? Number(data.image_height) : null)
      : existing.image_height;
    const nextLayoutStr = data.layout !== undefined
      ? JSON.stringify(data.layout)
      : existing.layout_json;
    const defaultProfileId = data.default_profile_id !== undefined
      ? (data.default_profile_id && Number(data.default_profile_id) > 0 ? Number(data.default_profile_id) : null)
      : existing.default_profile_id;
    const isDefault = isSuper && data.is_default !== undefined
      ? (data.is_default ? 1 : 0)
      : existing.is_default;

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      if (isSuper && isDefault === 1) {
        await conn.query('UPDATE voucher_templates SET is_default = 0 WHERE reseller_id IS NULL AND id <> ?', [
          Number(id),
        ]);
      }
      if (defaultProfileId !== null) {
        if (existing.reseller_id === null) {
          await conn.query(
            'UPDATE voucher_templates SET default_profile_id = NULL WHERE default_profile_id = ? AND reseller_id IS NULL AND id <> ?',
            [defaultProfileId, Number(id)]
          );
        } else {
          await conn.query(
            'UPDATE voucher_templates SET default_profile_id = NULL WHERE default_profile_id = ? AND reseller_id = ? AND id <> ?',
            [defaultProfileId, existing.reseller_id, Number(id)]
          );
        }
      }

      await conn.query(
        `UPDATE voucher_templates
         SET name = ?, mode = ?, image_path = ?, image_width = ?, image_height = ?,
             layout_json = ?, default_profile_id = ?, is_default = ?
         WHERE id = ?`,
        [
          name,
          mode,
          nextImagePath,
          nextImageWidth,
          nextImageHeight,
          nextLayoutStr,
          defaultProfileId,
          isDefault,
          Number(id),
        ]
      );

      await conn.commit();
      const updated = await this.getTemplateById(Number(id), actor);
      return { template: updated, previousImagePath };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async deleteTemplate(id, actor) {
    const [rows] = await this.pool.query('SELECT * FROM voucher_templates WHERE id = ?', [Number(id)]);
    if (rows.length === 0) throw makeError('القالب غير موجود', 404);
    const existing = rows[0];

    const isSuper = actor?.role === 'SUPER_ADMIN';
    if (!isSuper && (existing.reseller_id === null || Number(existing.reseller_id) !== Number(actor.id))) {
      throw makeError('غير مصرح لك بحذف هذا القالب', 403);
    }

    await this.pool.query('DELETE FROM voucher_templates WHERE id = ?', [Number(id)]);
    return { success: true, deletedImagePath: existing.image_path || null };
  }

  async duplicateTemplate(id, options = {}, actor) {
    const source = await this.getTemplateById(id, actor);
    const cloneName = String(options.name || `${source.name} (نسخة)`).trim();
    const isSuper = actor?.role === 'SUPER_ADMIN';
    const clonedLayout = JSON.parse(JSON.stringify(source.layout || createDefaultTemplateLayout(source.mode)));

    return await this.createTemplate(
      {
        name: cloneName,
        mode: source.mode,
        image_path: options.image_path !== undefined ? options.image_path : source.image_path,
        image_width: options.image_width !== undefined ? options.image_width : source.image_width,
        image_height: options.image_height !== undefined ? options.image_height : source.image_height,
        layout: clonedLayout,
        default_profile_id: null,
        reseller_id: isSuper ? source.reseller_id : Number(actor.id),
        is_default: false,
      },
      actor
    );
  }
}
