-- pg_trgm is a trusted extension, so the database's owner can create it without being a superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Lets the admin search match any part of a timelapse's name through an index instead of reading every row.
CREATE INDEX "Timelapse_name_trgm_idx" ON "Timelapse" USING GIN ("name" gin_trgm_ops);
