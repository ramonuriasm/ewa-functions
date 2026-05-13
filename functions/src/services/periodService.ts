import dayjs from "dayjs";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";
dayjs.extend(utc);
dayjs.extend(timezone);
import admin from 'firebase-admin';
import { CompanyPeriod } from '../models/CompanyPeriod';

const DEFAULT_TZ = process.env.DEFAULT_TZ || 'America/Mazatlan';

/**
 * Calcula los días completamente terminados entre startDate y now, considerando timezone.
 * @param now Instancia dayjs del momento actual
 * @param startDate Fecha de inicio (string o Date)
 * @param tz Zona horaria (ej: 'America/Mexico_City')
 * @returns Número de días completos trabajados
 */
export function calculateWorkedDays(
  now: string | Date,
  startDate: string | Date,
  tz: string = DEFAULT_TZ
): number {
  let startDay: dayjs.Dayjs;
  let nowDay: dayjs.Dayjs;

  // Parsear startDate
  if (typeof startDate === 'string' && (/Z$|[+-]\d{2}:\d{2}$/.test(startDate))) {
    startDay = dayjs(startDate).tz(tz).startOf('day');
  } else {
    startDay = dayjs.tz(startDate, tz).startOf('day');
  }

  // Parsear now
  if (typeof now === 'string' && (/Z$|[+-]\d{2}:\d{2}$/.test(now))) {
    nowDay = dayjs(now).tz(tz).startOf('day');
  } else {
    nowDay = dayjs.tz(now, tz).startOf('day');
  }

  if (nowDay.isBefore(startDay)) return 0;

  const days = nowDay.diff(startDay, 'day');
  return days < 0 ? 0 : days;
}

/**
 * Calcula la cantidad de días calendario únicos entre startDate y endDate (incluyendo ambos días), considerando timezones.
 * Si las fechas están en el mismo día, regresa 1. Si abarca dos días distintos, regresa 2, etc.
 * @param startDate Fecha de inicio (string o Date)
 * @param endDate Fecha de fin (string o Date)
 * @returns Número de días calendario únicos (mínimo 1)
 */
export function calculateTotalPeriodDays(startDate: string | Date, endDate: string | Date, tz: string = 'America/Mazatlan'): number {
  const start = dayjs(startDate).tz(tz).startOf('day');
  const end = dayjs(endDate).tz(tz).startOf('day');
  const diff = end.diff(start, 'day');
  if (diff < 0) return 0;
  return diff + 1;
}

/**
 * Busca el periodo activo de una compañía basado en la fecha actual y la zona horaria.
 * @param companyId string
 * @param tz string (ejemplo: 'America/Mazatlan')
 * @returns El periodo activo o null
 */
export async function findActivePeriodByCompanyId(companyId: string, tz: string = DEFAULT_TZ): Promise<CompanyPeriod | null> {
  const now = dayjs().tz(tz);
  const nowReference = now.format('YYYY-MM-DDTHH:mm:ssZ');
  const periodsSnap = await admin.firestore()
    .collection('companies_periods')
    .where('companyId', '==', companyId)
    .where('isActive', '==', true)
    .where('endDate', '>=', nowReference)
    .orderBy('endDate', 'asc')
    .limit(5)
    .get();

  for (const docSnap of periodsSnap.docs) {
    const pdata = docSnap.data();
    if (!pdata.isActive) continue;
    const start = dayjs(pdata.startDate).tz(tz);
    const end = dayjs(pdata.endDate).tz(tz);
    const cutoff = pdata.cutoffDate ? dayjs(pdata.cutoffDate).tz(tz) : end;
    if ((now.isAfter(start) && now.isBefore(end)) || now.isSame(start) || now.isSame(end)) {
      let isCutoff = false;
      if (cutoff && (now.isAfter(cutoff) || now.isSame(cutoff)) && (now.isBefore(end) || now.isSame(end))) {
        isCutoff = true;
      }
      // Retornar el objeto tipado como CompanyPeriod y agregar isCutoff calculado
      // Aseguramos que todos los campos requeridos por CompanyPeriod estén presentes
      return {
        id: docSnap.id,
        companyId: pdata.companyId,
        startDate: pdata.startDate,
        endDate: pdata.endDate,
        cutoffDate: pdata.cutoffDate,
        createdAt: pdata.createdAt?.toDate ? pdata.createdAt.toDate().toISOString() : pdata.createdAt,
        updatedAt: pdata.updatedAt?.toDate ? pdata.updatedAt.toDate().toISOString() : pdata.updatedAt,
        isActive: pdata.isActive,
        isCutoff
      };
    }
  }
  return null;
}
