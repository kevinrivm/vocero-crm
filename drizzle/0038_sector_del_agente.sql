-- 067: el sector del negocio (agent_profile.sector). Aditiva y anulable: una
-- instalación que actualiza queda en null = General y no cambia de
-- comportamiento hasta que alguien elija uno en la pantalla Agente.
-- IF NOT EXISTS: hay forks que ya la tienen desde su propia migración.
ALTER TABLE "agent_profile" ADD COLUMN IF NOT EXISTS "sector" text;
