/** HTML/text шаблоны писем приглашения и сброса пароля. Все данные экранируются. */

export const INVITE_SUBJECT = 'Приглашение в CRM AutoPartsDemo';
export const RESET_SUBJECT = 'Сброс пароля в CRM AutoPartsDemo';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function expiresText(value: Date): string {
  return value.toISOString();
}

export interface MailTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export function inviteMail(input: {
  readonly companyName: string;
  readonly roleLabel: string;
  readonly link: string;
  readonly expiresAt: Date;
}): MailTemplate {
  const company = escapeHtml(input.companyName);
  const role = escapeHtml(input.roleLabel);
  const link = escapeHtml(input.link);
  const expires = escapeHtml(expiresText(input.expiresAt));

  return {
    subject: INVITE_SUBJECT,
    text: [
      `Вас пригласили в CRM AutoPartsDemo — компания «${input.companyName}».`,
      `Роль: ${input.roleLabel}.`,
      `Ссылка для принятия приглашения: ${input.link}`,
      `Ссылка действует до ${expiresText(input.expiresAt)}.`,
      'Если вы не ожидали приглашение, просто проигнорируйте это письмо.',
    ].join('\n'),
    html: [
      '<!doctype html><html><body>',
      `<p>Вас пригласили в CRM AutoPartsDemo — компания «${company}».</p>`,
      `<p>Роль: <strong>${role}</strong>.</p>`,
      `<p><a href="${link}">Принять приглашение</a></p>`,
      `<p>Ссылка действует до ${expires}.</p>`,
      '<p>Если вы не ожидали приглашение, просто проигнорируйте это письмо.</p>',
      '</body></html>',
    ].join(''),
  };
}

export function resetMail(input: {
  readonly companyName: string;
  readonly link: string;
  readonly expiresAt: Date;
}): MailTemplate {
  const company = escapeHtml(input.companyName);
  const link = escapeHtml(input.link);
  const expires = escapeHtml(expiresText(input.expiresAt));

  return {
    subject: RESET_SUBJECT,
    text: [
      `Запрошен сброс пароля в CRM AutoPartsDemo для компании «${input.companyName}».`,
      `Ссылка для сброса пароля: ${input.link}`,
      `Ссылка действует до ${expiresText(input.expiresAt)}.`,
      'Если вы не запрашивали сброс, проигнорируйте письмо и сообщите администратору.',
    ].join('\n'),
    html: [
      '<!doctype html><html><body>',
      `<p>Запрошен сброс пароля в CRM AutoPartsDemo для компании «${company}».</p>`,
      `<p><a href="${link}">Сбросить пароль</a></p>`,
      `<p>Ссылка действует до ${expires}.</p>`,
      '<p>Если вы не запрашивали сброс, проигнорируйте письмо и сообщите администратору.</p>',
      '</body></html>',
    ].join(''),
  };
}

export function roleLabel(role: 'owner' | 'manager' | 'accountant'): string {
  switch (role) {
    case 'owner':
      return 'Владелец';
    case 'manager':
      return 'Менеджер';
    case 'accountant':
      return 'Бухгалтер';
  }
}

export function crmLink(origin: string, path: string): string {
  return `${origin.replace(/\/+$/u, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

export const SITE_VERIFY_SUBJECT = 'Подтвердите email — AutoPartsDemo';
export const SITE_RESET_SUBJECT = 'Сброс пароля — AutoPartsDemo';

export function siteVerifyMail(input: {
  readonly link: string;
  readonly expiresAt: Date;
}): MailTemplate {
  const link = escapeHtml(input.link);
  const expires = escapeHtml(expiresText(input.expiresAt));

  return {
    subject: SITE_VERIFY_SUBJECT,
    text: [
      'Спасибо за регистрацию на сайте AutoPartsDemo.',
      `Подтвердите email по ссылке: ${input.link}`,
      `Ссылка действует до ${expiresText(input.expiresAt)}.`,
      'Если вы не регистрировались, проигнорируйте письмо.',
    ].join('\n'),
    html: [
      '<!doctype html><html><body>',
      '<p>Спасибо за регистрацию на сайте AutoPartsDemo.</p>',
      `<p><a href="${link}">Подтвердить email</a></p>`,
      `<p>Ссылка действует до ${expires}.</p>`,
      '<p>Если вы не регистрировались, проигнорируйте письмо.</p>',
      '</body></html>',
    ].join(''),
  };
}

export function siteResetMail(input: {
  readonly link: string;
  readonly expiresAt: Date;
}): MailTemplate {
  const link = escapeHtml(input.link);
  const expires = escapeHtml(expiresText(input.expiresAt));

  return {
    subject: SITE_RESET_SUBJECT,
    text: [
      'Для вашего аккаунта на сайте AutoPartsDemo запрошен сброс пароля.',
      `Ссылка для сброса пароля: ${input.link}`,
      `Ссылка действует до ${expiresText(input.expiresAt)}.`,
      'Если вы не запрашивали сброс, проигнорируйте письмо.',
    ].join('\n'),
    html: [
      '<!doctype html><html><body>',
      '<p>Для вашего аккаунта на сайте AutoPartsDemo запрошен сброс пароля.</p>',
      `<p><a href="${link}">Сбросить пароль</a></p>`,
      `<p>Ссылка действует до ${expires}.</p>`,
      '<p>Если вы не запрашивали сброс, проигнорируйте письмо.</p>',
      '</body></html>',
    ].join(''),
  };
}
