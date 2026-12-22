-- A managed server is the game running on this computer: the backend sets a new password for each game.
ALTER TABLE game_servers ADD COLUMN managed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE game_servers ADD COLUMN live_password TEXT;
ALTER TABLE game_servers ADD COLUMN friendly_map TEXT REFERENCES maps (id);
CREATE UNIQUE INDEX idx_game_servers_one_managed ON game_servers (managed) WHERE managed = 1;
