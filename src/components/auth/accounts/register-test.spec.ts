import { ConflictException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AccountController } from './account.controller';
import { RegisterTestDto } from './account.dto';
import { AccountBffGuard } from './account.guards';
import { AccountService } from './account.service';

describe('develop preview test center registration', () => {
  const original = process.env;
  const input = {
    name: '  Test Center  ',
    full_name: '  Test Admin  ',
    phone: '+996555000001',
    password: 'temporary-password',
  };
  const dto = plainToInstance(RegisterTestDto, input);
  const tx = {
    organization: { create: jest.fn().mockResolvedValue({ id: 'new-org' }) },
    user: { create: jest.fn() },
  };
  const db = { $transaction: jest.fn((fn) => fn(tx)) };
  const service = new AccountService(db as never, {} as never, {} as never);

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'develop' };
  });
  afterEach(() => {
    process.env = original;
  });

  it.each([
    ['production', 'develop'],
    ['preview', 'master'],
    ['development', 'develop'],
    ['preview', ''],
    ['', ''],
  ])('rejects %s / %s without touching storage', async (env, branch) => {
    process.env.VERCEL_ENV = env;
    process.env.VERCEL_GIT_COMMIT_REF = branch;
    await expect(service.registerTest(dto)).rejects.toThrow(NotFoundException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { name: '  x ' },
    { full_name: ' ' },
    { phone: '123' },
    { password: 'x'.repeat(11) },
    { password: 'ю'.repeat(37) },
  ])('rejects invalid input %o', async (patch) => {
    expect(
      await validate(plainToInstance(RegisterTestDto, { ...input, ...patch })),
    ).not.toHaveLength(0);
  });

  it('creates a new active organization and a phone-only admin atomically', async () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AccountController)).toContain(
      AccountBffGuard,
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        AccountController.prototype.registerTest,
      ),
    ).toBe('register-test');
    expect(await validate(dto)).toHaveLength(0);
    const controller = new AccountController(service, {} as never);
    await expect(controller.registerTest(dto)).resolves.toEqual({
      success: true,
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const org = tx.organization.create.mock.calls[0][0].data;
    expect(org).toEqual({
      name: 'Test Center',
      phone: input.phone,
      status: 'ACTIVE',
      email: expect.stringMatching(/@example\.invalid$/),
    });
    const admin = tx.user.create.mock.calls[0][0].data;
    expect(admin).toEqual({
      full_name: 'Test Admin',
      organization_id: 'new-org',
      phone: input.phone,
      role: 'ADMIN',
      email: org.email,
      password: expect.any(String),
    });
    expect(await bcrypt.compare(input.password, admin.password)).toBe(true);
  });

  it('allows explicit local development only with an isolated database', async () => {
    process.env = {
      NODE_ENV: 'development',
      LOCAL_TEST_REGISTRATION: 'true',
      DATABASE_URL: 'postgresql://localhost:5432/bilim_dev',
    };
    await expect(service.registerTest(dto)).resolves.toEqual({ success: true });
    for (const url of [
      'postgresql://example.org/bilim_dev',
      'postgresql://localhost/production',
      'postgresql://localhost/bilim_dev?host=remote',
    ]) {
      process.env.DATABASE_URL = url;
      await expect(service.registerTest(dto)).rejects.toThrow(
        NotFoundException,
      );
    }
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('returns 409 when the phone is taken', async () => {
    tx.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.registerTest(dto)).rejects.toThrow(ConflictException);
  });
});
