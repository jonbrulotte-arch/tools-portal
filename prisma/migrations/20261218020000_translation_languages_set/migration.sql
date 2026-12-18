-- AlterEnum
ALTER TYPE "TranslationReason" ADD VALUE 'LANGUAGES_SET';

-- AlterTable
ALTER TABLE "SalsifyTaskRun" ADD COLUMN     "languagesAdded" INTEGER NOT NULL DEFAULT 0;

