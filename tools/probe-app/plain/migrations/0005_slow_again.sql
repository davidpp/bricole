-- A second slow file, for a restart that lands while it applies.
CREATE TABLE `slow_marker_2` AS
  WITH RECURSIVE `n`(`x`) AS (SELECT 1 UNION ALL SELECT `x` + 1 FROM `n` WHERE `x` < 60000000)
  SELECT count(*) AS `counted` FROM `n`;
