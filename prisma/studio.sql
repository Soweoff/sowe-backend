BEGIN;
-- CreateTable
CREATE TABLE "StudioGrant" (
    "userId" INTEGER NOT NULL,
    "scopes" TEXT[],

    CONSTRAINT "StudioGrant_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "StudioProject" (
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

    CONSTRAINT "StudioProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioFeedback" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "second" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudioFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioSale" (
    "id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "soldAt" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "cost" INTEGER NOT NULL,
    "clientId" INTEGER,

    CONSTRAINT "StudioSale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioMeeting" (
    "id" SERIAL NOT NULL,
    "eventId" TEXT NOT NULL,
    "clientId" INTEGER NOT NULL,
    "start" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "StudioMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioEntry" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "cover" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudioEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioSelection" (
    "id" INTEGER NOT NULL,
    "featured" TEXT[],

    CONSTRAINT "StudioSelection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StudioProject_clientId_due_idx" ON "StudioProject"("clientId", "due");

-- CreateIndex
CREATE INDEX "StudioFeedback_projectId_idx" ON "StudioFeedback"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioSale_reference_key" ON "StudioSale"("reference");

-- CreateIndex
CREATE INDEX "StudioSale_clientId_idx" ON "StudioSale"("clientId");

-- CreateIndex
CREATE INDEX "StudioSale_soldAt_idx" ON "StudioSale"("soldAt");

-- CreateIndex
CREATE UNIQUE INDEX "StudioMeeting_eventId_key" ON "StudioMeeting"("eventId");

-- CreateIndex
CREATE INDEX "StudioMeeting_clientId_start_idx" ON "StudioMeeting"("clientId", "start");

-- AddForeignKey
ALTER TABLE "StudioGrant" ADD CONSTRAINT "StudioGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioProject" ADD CONSTRAINT "StudioProject_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioFeedback" ADD CONSTRAINT "StudioFeedback_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "StudioProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioSale" ADD CONSTRAINT "StudioSale_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioMeeting" ADD CONSTRAINT "StudioMeeting_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
