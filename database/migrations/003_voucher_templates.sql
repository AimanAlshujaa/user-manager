-- =============================================================================
-- RadiusPro - Migration 003: Flexible Voucher Print Templates
-- Target: MariaDB 10.5+
-- =============================================================================
USE `radius`;

CREATE TABLE IF NOT EXISTS `voucher_templates` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `mode` ENUM('IMAGE_OVERLAY', 'CLASSIC_CARD') NOT NULL DEFAULT 'IMAGE_OVERLAY',
  `image_path` VARCHAR(255) DEFAULT NULL,
  `image_width` INT UNSIGNED DEFAULT NULL,
  `image_height` INT UNSIGNED DEFAULT NULL,
  `layout_json` LONGTEXT NOT NULL,
  `default_profile_id` INT UNSIGNED DEFAULT NULL,
  `reseller_id` INT UNSIGNED DEFAULT NULL,
  `is_default` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_templates_profile` (`default_profile_id`),
  KEY `idx_templates_reseller` (`reseller_id`),
  CONSTRAINT `fk_tpl_profile` FOREIGN KEY (`default_profile_id`) REFERENCES `profiles_meta` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_tpl_reseller` FOREIGN KEY (`reseller_id`) REFERENCES `resellers` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `voucher_batches`
  ADD COLUMN IF NOT EXISTS `template_id` INT UNSIGNED DEFAULT NULL AFTER `notes`;
