import { JournalStatus, Prisma } from '@prisma/client';
import { DatabaseService } from '../../database/database.service';

export async function getJournalAttendance(
  database: Pick<DatabaseService, 'journalEntry'>,
  organizationId: string,
  filters: Pick<Prisma.JournalEntryWhereInput, 'date' | 'teacher_id'> = {},
) {
  const counts = await database.journalEntry.groupBy({
    by: ['status'],
    where: { ...filters, organization_id: organizationId },
    _count: { _all: true },
  });
  const count = (status: JournalStatus) =>
    counts.find((row) => row.status === status)?._count._all ?? 0;
  const present = count(JournalStatus.PRESENT) + count(JournalStatus.LATE);
  const absent = count(JournalStatus.ABSENT);
  const total = present + absent;

  return {
    present,
    absent,
    rate: total ? Math.round((present / total) * 100) : 0,
  };
}
