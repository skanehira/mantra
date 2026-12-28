ALTER TABLE `improvements` ADD `reject_reason` text;
--> statement-breakpoint
UPDATE `improvement_events` SET `kind` = CASE `kind`
  WHEN 'item_adopted' THEN 'adopted'
  WHEN 'item_unadopted' THEN 'unadopted'
  WHEN 'item_rejected' THEN 'rejected'
  ELSE `kind`
END WHERE `kind` IN ('item_adopted', 'item_unadopted', 'item_rejected');
--> statement-breakpoint
UPDATE `improvements` SET `state` = CASE
  WHEN NOT EXISTS (SELECT 1 FROM `improvement_items` i WHERE i.`improvement_id` = `improvements`.`id`) THEN 'open'
  WHEN NOT EXISTS (SELECT 1 FROM `improvement_items` i WHERE i.`improvement_id` = `improvements`.`id` AND i.`state` <> 'applied') THEN 'applied'
  WHEN NOT EXISTS (SELECT 1 FROM `improvement_items` i WHERE i.`improvement_id` = `improvements`.`id` AND i.`state` <> 'rejected') THEN 'rejected'
  WHEN EXISTS (SELECT 1 FROM `improvement_items` i WHERE i.`improvement_id` = `improvements`.`id` AND i.`state` = 'applying') THEN 'applying'
  WHEN EXISTS (SELECT 1 FROM `improvement_items` i WHERE i.`improvement_id` = `improvements`.`id` AND i.`state` = 'adopted') THEN 'adopted'
  ELSE 'open'
END;
--> statement-breakpoint
UPDATE `improvements` SET `reject_reason` = (
  SELECT i.`reject_reason` FROM `improvement_items` i
  WHERE i.`improvement_id` = `improvements`.`id` AND i.`state` = 'rejected'
  ORDER BY i.`updated_at` DESC, i.`id` DESC LIMIT 1
) WHERE `state` = 'rejected';
--> statement-breakpoint
UPDATE `improvement_apply_runs` SET `applied_count` = (
  SELECT COUNT(DISTINCT i.`improvement_id`)
  FROM json_each(`improvement_apply_runs`.`item_ids`) j
  JOIN `improvement_items` i ON i.`id` = j.`value`
) WHERE `state` = 'done';
--> statement-breakpoint
ALTER TABLE `improvement_items` DROP COLUMN `state`;
--> statement-breakpoint
ALTER TABLE `improvement_items` DROP COLUMN `reject_reason`;
