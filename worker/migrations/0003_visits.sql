-- 到場集章（S2）：格式對應 web/js/visits-core.js（景點 id、第一次到場時間 t、用餐時段標記 s）
CREATE TABLE visits (
  user_id TEXT NOT NULL REFERENCES users (id),
  poi TEXT NOT NULL,
  t INTEGER NOT NULL,
  s TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, poi)
);

-- 路線完成紀錄：路線加站後已完成的要保留，所以必須存下第一次集滿的時間
CREATE TABLE visit_routes (
  user_id TEXT NOT NULL REFERENCES users (id),
  route TEXT NOT NULL,
  t INTEGER NOT NULL,
  PRIMARY KEY (user_id, route)
);
