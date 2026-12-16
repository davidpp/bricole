-- A third slow file, so a restart can land mid-apply once more.
CREATE TABLE `slow_marker_3` AS
  WITH RECURSIVE `n`(`x`) AS (SELECT 1 UNION ALL SELECT `x` + 1 FROM `n` WHERE `x` < 60000000)
  SELECT count(*) AS `counted` FROM `n`;
