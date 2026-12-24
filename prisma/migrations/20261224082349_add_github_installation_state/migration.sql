-- CreateTable
CREATE TABLE "GitHubInstallationState" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitHubInstallationState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GitHubInstallationState_stateHash_key" ON "GitHubInstallationState"("stateHash");

-- CreateIndex
CREATE INDEX "GitHubInstallationState_userId_idx" ON "GitHubInstallationState"("userId");

-- CreateIndex
CREATE INDEX "GitHubInstallationState_expiresAt_idx" ON "GitHubInstallationState"("expiresAt");

-- AddForeignKey
ALTER TABLE "GitHubInstallationState" ADD CONSTRAINT "GitHubInstallationState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
