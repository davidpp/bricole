-- Slow on purpose, so a restart can land while it applies: counts through a recursive sequence.
CREATE TABLE `slow_marker` AS
  WITH RECURSIVE `n`(`x`) AS (SELECT 1 UNION ALL SELECT `x` + 1 FROM `n` WHERE `x` < 60000000)
  SELECT count(*) AS `counted` FROM `n`;
