import { JournalStatus } from '@prisma/client';
import { DatabaseService } from '../../database/database.service';
import { getJournalAttendance } from './journal-attendance';

describe('getJournalAttendance', () => {
  const groupBy = jest.fn();
  const database = {
    journalEntry: { groupBy },
  } as unknown as Pick<DatabaseService, 'journalEntry'>;

  beforeEach(() => groupBy.mockReset());

  it('counts late students as attending and scopes the query to the selected teacher, organization, and dates', async () => {
    groupBy.mockResolvedValue([
      { status: JournalStatus.PRESENT, _count: { _all: 2 } },
      { status: JournalStatus.LATE, _count: { _all: 1 } },
      { status: JournalStatus.ABSENT, _count: { _all: 1 } },
    ]);
    const date = { gte: new Date('2026-12-01'), lte: new Date('2026-12-16') };

    await expect(
      getJournalAttendance(database, 'school', { date, teacher_id: 'teacher' }),
    ).resolves.toEqual({ present: 3, absent: 1, rate: 75 });
    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organization_id: 'school', teacher_id: 'teacher', date },
      }),
    );
  });

  it('returns zero attendance for an empty journal', async () => {
    groupBy.mockResolvedValue([]);

    await expect(getJournalAttendance(database, 'school')).resolves.toEqual({
      present: 0,
      absent: 0,
      rate: 0,
    });
  });
});
