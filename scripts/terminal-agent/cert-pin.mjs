#!/usr/bin/env node
/**
 * SHA-256 DER pin сертификата CRM для agent-settings.json
 * (CrmTransport.cs CertificateSha256Pin: 64 hex, регистр не важен).
 */
import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function certificatePin(pem, { uppercase = false } = {}) {
  const certificate = new X509Certificate(pem);
  const pin = createHash('sha256').update(certificate.raw).digest('hex');
  const text = uppercase ? pin.toUpperCase() : pin;

  return {
    pin: text,
    subject: certificate.subject,
    validFrom: new Date(certificate.validFrom).toISOString(),
    validTo: new Date(certificate.validTo).toISOString(),
    subjectAltName: certificate.subjectAltName ?? null,
  };
}

export function runCli(argv) {
  let certPath = '';
  let uppercase = false;
  let checklist = false;

  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--cert') {
      certPath = argv[index + 1] ?? '';
      index += 1;
    } else if (argv[index] === '--uppercase') {
      uppercase = true;
    } else if (argv[index] === '--checklist') {
      checklist = true;
    } else {
      console.error(`Неизвестный аргумент: ${argv[index]}`);
      process.exitCode = 2;
      return;
    }
  }

  if (certPath.length === 0) {
    console.error('Использование: cert-pin.mjs --cert <cert.pem> [--uppercase] [--checklist]');
    process.exitCode = 2;
    return;
  }

  const info = certificatePin(readFileSync(certPath), { uppercase });

  if (checklist) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  console.log(info.pin);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Не удалось прочитать сертификат');
    process.exitCode = 1;
  }
}
