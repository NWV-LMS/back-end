import { ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { AccountController } from './account.controller';
import { AccountEmailGuard } from './account.guards';
import { AccountMailService } from './account-mail.service';
import { AccountService } from './account.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';

describe('account email disabled', () => {
  const mail = new AccountMailService(
    new ConfigService({ ACCOUNT_EMAIL_ENABLED: 'false' }),
  );
  const guard = new AccountEmailGuard(mail);
  const controller = AccountController.prototype;
  const guards = (name: keyof AccountController): unknown[] =>
    Reflect.getMetadata(GUARDS_METADATA, controller[name]) ?? [];

  it('blocks email endpoints with 503 before JWT validation', () => {
    expect(() => guard.canActivate()).toThrow(ServiceUnavailableException);
    for (const method of [
      'register',
      'verify',
      'login',
      'forgot',
      'reset',
    ] as const) {
      expect(guards(method)[0]).toBe(AccountEmailGuard);
    }
    expect(guards('invite')).toEqual([AccountEmailGuard, JwtAuthGuard]);
  });

  it('keeps Google, onboarding and existing invitation redemption available', () => {
    for (const method of [
      'googleStart',
      'googleCallback',
      'googleLink',
      'link',
      'center',
      'select',
      'accept',
    ] as const) {
      expect(guards(method)).not.toContain(AccountEmailGuard);
    }
  });

  it('rejects email operations before any database or transport access', async () => {
    const get = jest.fn(() => {
      throw new Error('Unexpected database access');
    });
    const service = new AccountService(
      new Proxy({} as never, { get }),
      {} as never,
      mail,
    );
    const email = 'user@example.test';
    const password = 'sample-password';
    const token = 't'.repeat(43);
    const browser_binding = 'b'.repeat(43);
    for (const operation of [
      () =>
        service.register({
          email,
          password,
          full_name: 'Test User',
          browser_binding,
        }),
      () => service.verifyEmail({ token, browser_binding }),
      () => service.login({ email, password }),
      () => service.forgotPassword(email),
      () => service.resetPassword({ token, password }),
      () =>
        service.createInvitation('admin', 'org', { email, role: 'TEACHER' }),
      () => mail.send(email, 'verify-email', token),
    ]) {
      await expect(operation()).rejects.toThrow('Account email is disabled');
    }
    expect(get).not.toHaveBeenCalled();
  });
});
