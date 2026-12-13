import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { CreateEnrollmentDto } from '../../libs/dto/enrollment/create-enrollment.dto';
import { UpdateEnrollmentDto } from '../../libs/dto/enrollment/update-enrollment.dto';
import { QueryEnrollmentDto } from '../../libs/dto/enrollment/query-enrollment.dto';
import {
  EnrollmentResponseDto,
  CreateEnrollmentResponseDto,
  DeleteEnrollmentResponseDto,
} from '../../libs/dto/enrollment/enrollment-response.dto';
import { PaginatedEnrollmentResponseDto } from '../../libs/dto/enrollment/paginated-enrollment-response.dto';
import { Prisma } from '@prisma/client';
import { toEnrollmentResponse } from '../../libs/mappers/enrollment.mapper';
import { EnrollmentActor, enrollmentAccessWhere } from './enrollment-access';

const ENROLLMENT_INCLUDE = {
  student: {
    select: {
      id: true,
      name: true,
      phone: true,
      status: true,
    },
  },
  group: {
    select: {
      id: true,
      name: true,
      course: {
        select: {
          id: true,
          title: true,
          price: true,
        },
      },
      teacher: {
        select: {
          id: true,
          full_name: true,
        },
      },
    },
  },
} as const;

@Injectable()
export class EnrollmentService {
  constructor(private readonly database: DatabaseService) {}

  async create(
    organizationId: string,
    dto: CreateEnrollmentDto,
  ): Promise<CreateEnrollmentResponseDto> {
    const student = await this.database.student.findFirst({
      where: {
        id: dto.student_id,
        organization_id: organizationId,
      },
    });

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const group = await this.database.group.findFirst({
      where: {
        id: dto.group_id,
        organization_id: organizationId,
        course: { organization_id: organizationId },
        teacher: { organization_id: organizationId },
      },
    });

    if (!group) {
      throw new NotFoundException('Group not found');
    }

    const existingEnrollment = await this.database.enrollment.findFirst({
      where: {
        organization_id: organizationId,
        student_id: dto.student_id,
        group_id: dto.group_id,
      },
    });

    if (existingEnrollment) {
      throw new BadRequestException(
        'This student is already enrolled in this group',
      );
    }

    const enrollment = await this.database.enrollment.create({
      data: {
        organization_id: organizationId,
        student_id: dto.student_id,
        group_id: dto.group_id,
        monthly_fee: dto.monthly_fee ?? 0,
        discount_amount: dto.discount_amount ?? 0,
        billing_active: dto.billing_active ?? true,
      },
      include: ENROLLMENT_INCLUDE,
    });

    return {
      message: 'Enrollment created successfully',
      // Always return API-safe DTO, not raw DB entity.
      enrollment: toEnrollmentResponse(enrollment),
    };
  }

  async findAll(
    organizationId: string,
    query: QueryEnrollmentDto,
    actor: EnrollmentActor,
  ): Promise<PaginatedEnrollmentResponseDto> {
    const { page, limit, student_id, group_id } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.EnrollmentWhereInput = {
      ...enrollmentAccessWhere(organizationId, actor),
      ...(group_id ? { group_id } : {}),
    };

    if (student_id) {
      where.student_id = student_id;
    }

    const [items, total] = await Promise.all([
      this.database.enrollment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { enrolled_at: 'desc' },
        include: ENROLLMENT_INCLUDE,
      }),
      this.database.enrollment.count({ where }),
    ]);

    return {
      // Map DB entities to DTOs to keep API contract stable.
      items: items.map(toEnrollmentResponse),
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(
    id: string,
    organizationId: string,
    actor: EnrollmentActor,
  ): Promise<EnrollmentResponseDto> {
    const enrollment = await this.database.enrollment.findFirst({
      where: {
        id,
        ...enrollmentAccessWhere(organizationId, actor),
      },
      include: ENROLLMENT_INCLUDE,
    });

    if (!enrollment) {
      throw new NotFoundException('Enrollment not found');
    }

    // Convert DB entity to response DTO.
    return toEnrollmentResponse(enrollment);
  }

  async findByGroup(
    groupId: string,
    organizationId: string,
    actor: EnrollmentActor,
  ): Promise<EnrollmentResponseDto[]> {
    const group = await this.database.group.findFirst({
      where: {
        id: groupId,
        organization_id: organizationId,
        ...(actor.role === 'TEACHER' ? { teacher_id: actor.sub } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException('Group not found');
    }

    const enrollments = await this.database.enrollment.findMany({
      where: {
        group_id: groupId,
        ...enrollmentAccessWhere(organizationId, actor),
      },
      orderBy: { enrolled_at: 'desc' },
      include: ENROLLMENT_INCLUDE,
    });

    // Map DB entities to DTOs to keep API contract stable.
    return enrollments.map(toEnrollmentResponse);
  }

  async findByStudent(
    studentId: string,
    organizationId: string,
    actor: EnrollmentActor,
  ): Promise<EnrollmentResponseDto[]> {
    const student = await this.database.student.findFirst({
      where: {
        id: studentId,
        organization_id: organizationId,
      },
    });

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const enrollments = await this.database.enrollment.findMany({
      where: {
        student_id: studentId,
        ...enrollmentAccessWhere(organizationId, actor),
      },
      orderBy: { enrolled_at: 'desc' },
      include: ENROLLMENT_INCLUDE,
    });

    // Map DB entities to DTOs to keep API contract stable.
    return enrollments.map(toEnrollmentResponse);
  }

  async update(
    id: string,
    organizationId: string,
    dto: UpdateEnrollmentDto,
    actor: EnrollmentActor,
  ): Promise<EnrollmentResponseDto> {
    const current = await this.findOne(id, organizationId, actor);

    if (dto.student_id) {
      const student = await this.database.student.findFirst({
        where: { id: dto.student_id, organization_id: organizationId },
      });
      if (!student) throw new NotFoundException('Student not found');
    }

    if (dto.group_id) {
      const group = await this.database.group.findFirst({
        where: {
          id: dto.group_id,
          organization_id: organizationId,
          course: { organization_id: organizationId },
          teacher: { organization_id: organizationId },
        },
      });

      if (!group) {
        throw new NotFoundException('Group not found');
      }

      const [attendance, progress] = await Promise.all([
        this.database.attendance.count({
          where: {
            enrollment_id: id,
            lesson: { course_id: { not: group.course_id } },
          },
        }),
        this.database.progress.count({
          where: {
            enrollment_id: id,
            lesson: { course_id: { not: group.course_id } },
          },
        }),
      ]);
      if (attendance || progress) {
        throw new BadRequestException(
          'Cannot move enrollment to a different course with existing attendance or progress',
        );
      }
    }

    if (dto.student_id || dto.group_id) {
      const existingEnrollment = await this.database.enrollment.findFirst({
        where: {
          organization_id: organizationId,
          id: { not: id },
          student_id: dto.student_id ?? current.student_id,
          group_id: dto.group_id ?? current.group_id,
        },
      });

      if (existingEnrollment) {
        throw new BadRequestException(
          'This student is already enrolled in this group',
        );
      }
    }

    const updated = await this.database.enrollment.update({
      where: { id },
      data: {
        student_id: dto.student_id,
        group_id: dto.group_id,
        monthly_fee: dto.monthly_fee,
        discount_amount: dto.discount_amount,
        billing_active: dto.billing_active,
      },
      include: ENROLLMENT_INCLUDE,
    });

    // Convert DB entity to response DTO.
    return toEnrollmentResponse(updated);
  }

  async remove(
    id: string,
    organizationId: string,
    actor: EnrollmentActor,
  ): Promise<DeleteEnrollmentResponseDto> {
    const enrollment = await this.findOne(id, organizationId, actor);

    const [relatedAttendance, relatedProgress, relatedInvoiceItems] =
      await Promise.all([
        this.database.attendance.count({ where: { enrollment_id: id } }),
        this.database.progress.count({ where: { enrollment_id: id } }),
        this.database.invoiceItem.count({ where: { enrollment_id: id } }),
      ]);

    // InvoiceItem.enrollment is ON DELETE RESTRICT, so a hard delete would fail
    // with an opaque Prisma P2003 ("Database request error"). Explain the
    // supported path instead: stop billing, keep the financial history.
    if (relatedInvoiceItems > 0) {
      throw new BadRequestException(
        'This enrollment is referenced by invoices and cannot be deleted. Set billing_active=false to stop invoicing it.',
      );
    }

    await this.database.$transaction(async (tx) => {
      if (relatedAttendance > 0) {
        await tx.attendance.deleteMany({
          where: { enrollment_id: id },
        });
      }

      if (relatedProgress > 0) {
        await tx.progress.deleteMany({
          where: { enrollment_id: id },
        });
      }

      await tx.enrollment.delete({
        where: { id },
      });
    });

    return {
      message: `Enrollment deleted. ${relatedAttendance} attendance and ${relatedProgress} progress entries were also deleted.`,
      deletedId: enrollment.id,
    };
  }
}
