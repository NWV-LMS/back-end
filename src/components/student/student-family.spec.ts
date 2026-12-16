import { StudentStatus, UserRole } from '@prisma/client';
import { DatabaseService } from '../../database/database.service';
import { StudentService } from './student.service';

describe('related students on student profiles', () => {
  const findFirst = jest.fn();
  const findMany = jest.fn();
  const service = new StudentService({
    student: { findFirst, findMany },
    payment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }) },
  } as unknown as DatabaseService);

  beforeEach(() => {
    findMany.mockReset();
    findFirst.mockResolvedValue({
      id: 'student',
      parent_phone: '+996555123456',
      enrollments: [],
    });
  });

  it('returns a limited summary of other students with the same parent phone in the same organization', async () => {
    const related = { id: 'sibling', name: 'Sibling', status: StudentStatus.ACTIVE };
    findMany.mockResolvedValue([related]);

    const detail = await service.getStudentDetail('student', 'center', {
      sub: 'admin',
      role: UserRole.ADMIN,
    });

    expect(detail.related_students).toEqual([related]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organization_id: 'center',
          parent_phone: '+996555123456',
          id: { not: 'student' },
          status: { not: StudentStatus.DELETED },
          deleted_at: null,
        },
        select: { id: true, name: true, status: true },
      }),
    );
  });

  it('does not look up related students for a teacher', async () => {
    const detail = await service.getStudentDetail('student', 'center', {
      sub: 'teacher',
      role: UserRole.TEACHER,
    });

    expect(detail.related_students).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('does not match other students against a blank parent phone', async () => {
    findFirst.mockResolvedValue({ parent_phone: ' ', enrollments: [] });

    const detail = await service.getStudentDetail('student', 'center', {
      sub: 'admin',
      role: UserRole.ADMIN,
    });

    expect(detail.related_students).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
