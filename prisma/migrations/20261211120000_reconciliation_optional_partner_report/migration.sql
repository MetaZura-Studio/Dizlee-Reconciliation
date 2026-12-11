-- Allow OpCo-only reconciliations (Partner report optional).
-- One row per OpCo–Partner–period (soft-delete revive pattern).
--
-- MySQL will not drop `uq_reconciliations` while `reconciliations_opco_id_fkey`
-- relies on its leftmost prefix — add a dedicated opco_id index first.
-- Also drop the partner_report FK before altering nullability.

CREATE INDEX `idx_reconciliations_opco_id` ON `reconciliations` (`opco_id`);

ALTER TABLE `reconciliations` DROP FOREIGN KEY `reconciliations_partner_report_id_fkey`;

ALTER TABLE `reconciliations` DROP INDEX `uq_reconciliations`;

ALTER TABLE `reconciliations` MODIFY `partner_report_id` BIGINT NULL;

ALTER TABLE `reconciliations`
  ADD CONSTRAINT `reconciliations_partner_report_id_fkey`
  FOREIGN KEY (`partner_report_id`) REFERENCES `reports`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX `uq_reconciliations_lane_period`
  ON `reconciliations` (`opco_id`, `partner_id`, `year`, `month`);
