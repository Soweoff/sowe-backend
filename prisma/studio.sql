-- Uma única operação atômica, sem DML nem alterações em tabelas existentes.
-- A trava serializa instâncias simultâneas durante a primeira implantação.
DO $studio_v1$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    PERFORM pg_advisory_xact_lock(14761924, 1);

    CREATE TABLE IF NOT EXISTS "StudioGrant" (
        "userId" INTEGER NOT NULL,
        "scopes" TEXT[],

        CONSTRAINT "StudioGrant_pkey" PRIMARY KEY ("userId"),
        CONSTRAINT "StudioGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "StudioProject" (
        "id" SERIAL NOT NULL,
        "clientId" INTEGER NOT NULL,
        "title" TEXT NOT NULL,
        "brief" TEXT NOT NULL,
        "due" TEXT NOT NULL,
        "version" INTEGER NOT NULL DEFAULT 1,
        "preview" TEXT NOT NULL,
        "delivery" TEXT,
        "status" TEXT NOT NULL DEFAULT 'REVIEW',
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "StudioProject_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StudioProject_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "StudioFeedback" (
        "id" SERIAL NOT NULL,
        "projectId" INTEGER NOT NULL,
        "version" INTEGER NOT NULL,
        "second" INTEGER NOT NULL,
        "message" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "StudioFeedback_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StudioFeedback_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "StudioProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "StudioSale" (
        "id" SERIAL NOT NULL,
        "reference" TEXT NOT NULL,
        "channel" TEXT NOT NULL,
        "label" TEXT NOT NULL,
        "soldAt" TEXT NOT NULL,
        "currency" TEXT NOT NULL,
        "amount" INTEGER NOT NULL,
        "cost" INTEGER NOT NULL,
        "clientId" INTEGER,

        CONSTRAINT "StudioSale_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StudioSale_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "StudioMeeting" (
        "id" SERIAL NOT NULL,
        "eventId" TEXT NOT NULL,
        "clientId" INTEGER NOT NULL,
        "start" TEXT NOT NULL,
        "subject" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'PENDING',

        CONSTRAINT "StudioMeeting_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StudioMeeting_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "StudioEntry" (
        "id" SERIAL NOT NULL,
        "kind" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "description" TEXT NOT NULL,
        "cover" TEXT NOT NULL,
        "url" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "StudioEntry_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE IF NOT EXISTS "StudioSelection" (
        "id" INTEGER NOT NULL,
        "featured" TEXT[],

        CONSTRAINT "StudioSelection_pkey" PRIMARY KEY ("id")
    );

    CREATE INDEX IF NOT EXISTS "StudioProject_clientId_due_idx" ON "StudioProject"("clientId", "due");

    CREATE INDEX IF NOT EXISTS "StudioFeedback_projectId_idx" ON "StudioFeedback"("projectId");

    CREATE UNIQUE INDEX IF NOT EXISTS "StudioSale_reference_key" ON "StudioSale"("reference");

    CREATE INDEX IF NOT EXISTS "StudioSale_clientId_idx" ON "StudioSale"("clientId");

    CREATE INDEX IF NOT EXISTS "StudioSale_soldAt_idx" ON "StudioSale"("soldAt");

    CREATE UNIQUE INDEX IF NOT EXISTS "StudioMeeting_eventId_key" ON "StudioMeeting"("eventId");

    CREATE INDEX IF NOT EXISTS "StudioMeeting_clientId_start_idx" ON "StudioMeeting"("clientId", "start");
END;
$studio_v1$;
