-- AlterTable
ALTER TABLE "SimulationConfig" ADD COLUMN     "studentCard" JSONB;

-- AlterTable
ALTER TABLE "SimulationSubmission" ADD COLUMN     "studentCard" JSONB;
