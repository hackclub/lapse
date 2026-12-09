-- Feature flags and experiments: see docs/feature-flags.md.

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "key" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "salt" TEXT NOT NULL,
    "variants" JSONB NOT NULL DEFAULT '[]',
    "rules" JSONB NOT NULL DEFAULT '[]',
    "experimentGoal" TEXT,
    "experimentStartedAt" TIMESTAMP(3),
    "experimentEndedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagCohort" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "userIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conditions" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "FlagCohort_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagOverride" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "flagId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "FlagOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlagChange" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entity" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "FlagChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FeatureFlag_key_key" ON "FeatureFlag"("key");

-- CreateIndex
CREATE UNIQUE INDEX "FlagCohort_key_key" ON "FlagCohort"("key");

-- CreateIndex
CREATE INDEX "FlagOverride_userId_idx" ON "FlagOverride"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FlagOverride_flagId_userId_key" ON "FlagOverride"("flagId", "userId");

-- CreateIndex
CREATE INDEX "FlagChange_entity_entityKey_createdAt_idx" ON "FlagChange"("entity", "entityKey", "createdAt");

-- AddForeignKey
ALTER TABLE "FlagOverride" ADD CONSTRAINT "FlagOverride_flagId_fkey" FOREIGN KEY ("flagId") REFERENCES "FeatureFlag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlagOverride" ADD CONSTRAINT "FlagOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlagChange" ADD CONSTRAINT "FlagChange_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The Browser-hidden test moves onto flags: same three variants, still only for signed-in users on a computer. Users
-- already in it keep their variant through their `ExperimentAssignment` row. Users restricted on Hackatime are no
-- longer left out: telling them apart means asking Hackatime, which `flags.evaluate` would do on every page load.
INSERT INTO "FeatureFlag" ("id", "updatedAt", "key", "description", "enabled", "salt", "variants", "rules", "experimentGoal", "experimentStartedAt")
VALUES (
    gen_random_uuid()::text,
    CURRENT_TIMESTAMP,
    'browser-hidden',
    'Whether, on a computer, the Browser recording option is tucked behind a "Record in browser (less stable)" link, and whether that link sits under the Start button or above the options.',
    true,
    'browser-hidden',
    '[{"key": "none", "weight": 1}, {"key": "link-below", "weight": 1}, {"key": "link-above", "weight": 1}]',
    '[{"id": "computers", "description": "Signed-in users on a computer", "conditions": [{"type": "property", "property": "signedIn", "operator": "is", "value": true}, {"type": "property", "property": "platform", "operator": "in", "value": ["windows", "macos", "linux"]}], "rollout": 100, "variant": null}]',
    'desktop-recording-started',
    '2026-12-01T14:15:23Z'
);
