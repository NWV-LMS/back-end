import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { OrganizationStatus, Prisma, UserRole } from '@prisma/client';
import { UserUpdateDto } from '../../libs/dto/auth/userUpdate.dto';
import { InviteUserDto } from '../../libs/dto/auth/invite-user.dto';
import { LoginDto, LoginResponseDto } from '../../libs/dto/auth/login.dto';
import { User } from '../../libs/dto/user/user-response.dto';
import { JwtPayload } from '../../libs/types/auth';
import { T } from '../../libs/types/common';
import { toUserResponse } from '../../libs/mappers/user.mapper';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { QueryPlatformUserDto } from '../../libs/dto/user/query-platform-user.dto';
import { PaginatedUserResponseDto } from '../../libs/dto/user/paginated-user-response.dto';
import { QueryOrganizationUserDto } from '../../libs/dto/user/query-organization-user.dto';

@Injectable()
export class UserService {
  // Fixed bcrypt hash compared against on the "user not found" path so that a
  // login attempt for a non-existent phone takes the same time as one for a
  // real account. Without this, response timing leaks which numbers exist.
  private readonly dummyPasswordHash = bcrypt.hashSync(
    'invalid-placeholder-password',
    10,
  );

  constructor(
    private database: DatabaseService,
    private authService: AuthService,
  ) {}

  //* Login
  async login(input: LoginDto): Promise<LoginResponseDto> {
    const user = await this.database.user.findUnique({
      where: { phone: input.phone },
      include: {
        organization: { select: { status: true, name: true, logo_url: true } },
      },
    });

    // Always run a bcrypt comparison — even when no user matched — so the
    // response time does not reveal whether the phone number is registered.
    // For the not-found case we compare against a fixed dummy hash.
    const passwordMatch = await bcrypt.compare(
      input.password,
      user?.password ?? this.dummyPasswordHash,
    );

    // Uniform failure for both "no such user" and "wrong password": identical
    // status and message, so neither response leaks whether the account exists.
    if (!user || !passwordMatch) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Organization status is checked only AFTER credentials are verified, so an
    // attacker without a valid password can never reach this branch and use the
    // differing error to discover that a phone number is registered.
    if (
      user.role !== UserRole.SUPER_ADMIN &&
      user.organization?.status !== OrganizationStatus.ACTIVE
    ) {
      throw new ForbiddenException('Organization is inactive');
    }

    const payload: JwtPayload = {
      sub: user.id,
      id: user.id, // Added id
      role: user.role,
      email: user.email,
      phone: user.phone,
      name: user.full_name,
      organization_id: user.organization_id,
    };

    const tokens = await this.authService.generateTokens(payload);
    await this.authService.storeRefreshToken(user.id, tokens.refreshToken);

    // Bookkeeping only: a failed timestamp write must never turn a valid login
    // into an error the user cannot get past.
    await this.database.user
      .update({ where: { id: user.id }, data: { last_login_at: new Date() } })
      .catch(() => undefined);

    return {
      ...tokens,
      // Always return API-safe DTO, not raw DB entity.
      user: toUserResponse(user),
    } as LoginResponseDto;
  }

  //***me */
  async me(userId: string) {
    const user = await this.database.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        organization_id: true,
        full_name: true,
        phone: true,
        created_at: true,
        updated_at: true,
        organization: { select: { name: true, logo_url: true } },
      },
    });

    if (!user) {
      throw new UnauthorizedException();
    }

    return toUserResponse(user as any);
  }

  //****  Logout */

  async logout(userId: string) {
    await this.database.user.update({
      where: { id: userId },
      data: { refresh_token: null } as T,
    });
    return { success: true };
  }

  //*** Update User */

  async updateUser(userId: string, input: UserUpdateDto): Promise<User> {
    // Explicitly allow profile fields only, even when called outside a controller.
    const data: Prisma.UserUpdateManyMutationInput = {
      full_name: input.full_name,
      email: input.email,
      phone: input.phone,
    };
    const where: Prisma.UserWhereInput = { id: userId };

    if (input.new_password) {
      if (!input.password) {
        throw new BadRequestException(
          'Current password is required to set a new password',
        );
      }
      if (input.new_password !== input.confirm_new_password) {
        throw new BadRequestException('Passwords do not match');
      }

      const user = await this.database.user.findUnique({
        where: { id: userId },
        select: { password: true },
      });
      if (!user) {
        throw new UnauthorizedException();
      }

      const isMatch = await bcrypt.compare(input.password, user.password);
      if (!isMatch) {
        throw new BadRequestException('Current password is incorrect');
      }

      // Do expensive hashing before opening the transaction. Compare-and-swap
      // below rejects a concurrent password change made after this read.
      where.password = user.password;
      data.password = await bcrypt.hash(input.new_password, 10);
      data.refresh_token = null;
    }

    return this.database.$transaction(async (tx) => {
      // A failed password check must not persist any profile changes. Password,
      // profile, and refresh-session revocation are written atomically.
      const result = await tx.user.updateMany({ where, data });
      if (result.count !== 1) {
        if (input.new_password) {
          throw new BadRequestException(
            'Password changed concurrently; retry with the current password',
          );
        }
        throw new UnauthorizedException();
      }

      const updated = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          role: true,
          organization_id: true,
          full_name: true,
          phone: true,
          created_at: true,
          updated_at: true,
        },
      });
      return toUserResponse(updated as any);
    });
  }

  /**
   * Invite a new user to the organization
   * Only ADMIN can invite users
   */
  async inviteUser(input: InviteUserDto, organizationId: string): Promise<any> {
    // Prevent SUPER_ADMIN creation from organization scope
    if (input.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Cannot create SUPER_ADMIN from organization scope',
      );
    }

    // Check phone uniqueness (GLOBAL - used for login)
    const existingByPhone = await this.database.user.findUnique({
      where: { phone: input.phone },
    });
    if (existingByPhone) {
      throw new BadRequestException('User with this phone already exists');
    }

    // Check email uniqueness (ORGANIZATION SCOPE)
    const existingByEmail = await this.database.user.findFirst({
      where: {
        email: input.email,
        organization_id: organizationId,
      },
    });
    if (existingByEmail) {
      throw new BadRequestException(
        'User with this email already exists in your organization',
      );
    }

    // Generate password if not provided
    const password = input.password ?? Math.random().toString(36).slice(-10);
    const hashed = await bcrypt.hash(password, 10);

    // Create user
    const user = await this.database.user.create({
      data: {
        organization_id: organizationId,
        full_name: input.full_name,
        email: input.email,
        phone: input.phone,
        password: hashed,
        role: input.role,
      },
      select: {
        id: true,
        organization_id: true,
        full_name: true,
        email: true,
        phone: true,
        role: true,
        created_at: true,
      },
    });

    return {
      // Always return API-safe DTO, not raw DB entity.
      user: toUserResponse(user as any),
      temporaryPassword: input.password ? undefined : password,
    };
  }

  // statusiniham return qilish kk
  getAllUsers(): Promise<User[]> {
    return this.database.user
      .findMany({
        select: {
          id: true,
          email: true,
          role: true,
          organization_id: true,
          full_name: true,
          phone: true,
          created_at: true,
          updated_at: true,
        },
      })
      .then((users) => users.map((u) => toUserResponse(u as any)));
  }

  async listUsersForPlatform(
    query: QueryPlatformUserDto,
  ): Promise<PaginatedUserResponseDto> {
    const { page = 1, limit = 20, search, organization_id, role } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {};
    if (organization_id) where.organization_id = organization_id;
    if (role) where.role = role;
    if (search) {
      where.OR = [
        { full_name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ];
    }

    const [items, total] = await Promise.all([
      this.database.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          email: true,
          role: true,
          organization_id: true,
          full_name: true,
          phone: true,
          created_at: true,
          updated_at: true,
        },
      }),
      this.database.user.count({ where }),
    ]);

    return {
      items: items.map((u) => toUserResponse(u as any)),
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async listUsersForOrganization(
    organizationId: string,
    query: QueryOrganizationUserDto,
  ): Promise<PaginatedUserResponseDto> {
    const { page = 1, limit = 20, search, role } = query;
    const skip = (page - 1) * limit;

    const where: any = {
      organization_id: organizationId,
    };

    if (role) where.role = role;
    if (search) {
      where.OR = [
        { full_name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ];
    }

    const [items, total] = await Promise.all([
      this.database.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          email: true,
          role: true,
          organization_id: true,
          full_name: true,
          phone: true,
          created_at: true,
          updated_at: true,
        },
      }),
      this.database.user.count({ where }),
    ]);

    return {
      items: items.map((u) => toUserResponse(u as any)),
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }
}
