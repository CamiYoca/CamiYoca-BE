-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "MsUser" (
    "id" UUID NOT NULL,
    "uid" VARCHAR(128) NOT NULL,
    "name" VARCHAR(10) NOT NULL DEFAULT 'Ikan 07',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MsUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrRound" (
    "id" UUID NOT NULL,
    "mode" VARCHAR(12) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrResult" (
    "roundId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "won" BOOLEAN NOT NULL,
    "tags" INTEGER NOT NULL,

    CONSTRAINT "TrResult_pkey" PRIMARY KEY ("roundId","userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "MsUser_uid_key" ON "MsUser"("uid");

-- CreateIndex
CREATE INDEX "TrResult_userId_won_idx" ON "TrResult"("userId", "won");

-- AddForeignKey
ALTER TABLE "TrResult" ADD CONSTRAINT "TrResult_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "TrRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrResult" ADD CONSTRAINT "TrResult_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MsUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
