-- =============================================================================
-- RadiusPro - Migration 004: Reports, Price Snapshots & Deleted Cards Archive
-- Target: MariaDB 10.5+ (uses ADD COLUMN IF NOT EXISTS / CREATE INDEX IF NOT EXISTS)
-- =============================================================================
USE `radius`;

-- 1. Snapshot retail unit_price & total_price on `voucher_batches` at issuance time
ALTER TABLE `voucher_batches` ADD COLUMN IF NOT EXISTS `unit_price` DECIMAL(10, 2) DEFAULT NULL AFTER `unit_cost`;
ALTER TABLE `voucher_batches` ADD COLUMN IF NOT EXISTS `total_price` DECIMAL(12, 2) DEFAULT NULL AFTER `total_cost`;

UPDATE `voucher_batches` vb
JOIN `profiles_meta` pm ON pm.id = vb.profile_id
SET vb.unit_price = pm.price,
    vb.total_price = ROUND(pm.price * vb.quantity, 2)
WHERE vb.unit_price IS NULL;

-- 2. Archive table for deleted cards so historical sales & profit reports remain accurate
CREATE TABLE IF NOT EXISTS `voucher_cards_archive` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `original_card_id` BIGINT UNSIGNED DEFAULT NULL,
  `batch_id` BIGINT UNSIGNED DEFAULT NULL,
  `batch_code` VARCHAR(40) DEFAULT NULL,
  `reseller_id` INT UNSIGNED NOT NULL,
  `reseller_role` ENUM('SUPER_ADMIN', 'RESELLER') NOT NULL DEFAULT 'RESELLER',
  `profile_id` INT UNSIGNED NOT NULL,
  `profile_name` VARCHAR(64) DEFAULT NULL,
  `profile_display_name` VARCHAR(120) DEFAULT NULL,
  `username` VARCHAR(64) NOT NULL,
  `serial_number` VARCHAR(32) DEFAULT NULL,
  `unit_price` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  `unit_cost` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  `final_status` VARCHAR(24) NOT NULL DEFAULT 'EXPIRED',
  `primary_expired_reason` VARCHAR(24) DEFAULT NULL,
  `first_used_at` DATETIME DEFAULT NULL,
  `expires_at` DATETIME DEFAULT NULL,
  `used_uptime_seconds` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `used_upload_bytes` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `used_download_bytes` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `card_created_at` DATETIME DEFAULT NULL,
  `archived_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_vca_first_used` (`first_used_at`),
  KEY `idx_vca_reseller_first_used` (`reseller_id`, `first_used_at`),
  KEY `idx_vca_profile_first_used` (`profile_id`, `first_used_at`),
  KEY `idx_vca_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Additional accounting indexes for fast daily/period report queries
CREATE INDEX IF NOT EXISTS `idx_radacct_stoptime` ON `radacct` (`acctstoptime`);
CREATE INDEX IF NOT EXISTS `idx_radacct_updatetime` ON `radacct` (`acctupdatetime`);
