/*
  Warnings:

  - You are about to drop the column `codeVerifier` on the `GitHubOAuthState` table. All the data in the column will be lost.
  - Added the required column `encryptedCodeVerifier` to the `GitHubOAuthState` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "GitHubOAuthState" DROP COLUMN "codeVerifier",
ADD COLUMN     "encryptedCodeVerifier" TEXT NOT NULL;
