-- =============================================================================
-- RadiusPro - Migration 005: Custom Vouchers & Per-Card Simultaneous-Use
-- Target: MariaDB 10.5+ (uses ADD COLUMN IF NOT EXISTS)
-- =============================================================================
USE `radius`;

-- 1. Allow per-card concurrent session override (NULL = inherit from profile)
ALTER TABLE `voucher_cards`
  ADD COLUMN IF NOT EXISTS `simultaneous_use` INT UNSIGNED DEFAULT NULL
  COMMENT 'NULL = inherit profile simultaneous_use; >= 1 = per-card override';

-- 2. Ensure profile-level Port-Limit and Mikrotik-Rate-Limit use '=' so per-user radreply ':=' overrides cleanly
UPDATE `radgroupreply`
SET `op` = '='
WHERE `attribute` IN ('Port-Limit', 'Mikrotik-Rate-Limit')
  AND `op` = ':='
  AND `groupname` NOT LIKE '__sim_use_%';

-- 3. Ensure active profiles include Fall-Through = Yes so priority-2 override groups evaluate reliably
INSERT INTO `radgroupreply` (`groupname`, `attribute`, `op`, `value`)
SELECT pm.`name`, 'Fall-Through', '=', 'Yes'
FROM `profiles_meta` pm
WHERE pm.`is_active` = 1
  AND NOT EXISTS (
    SELECT 1 FROM `radgroupreply` rgr
    WHERE rgr.`groupname` = pm.`name` AND rgr.`attribute` = 'Fall-Through'
  );
