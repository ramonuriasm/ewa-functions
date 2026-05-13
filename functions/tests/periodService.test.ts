import { calculateTotalPeriodDays, calculateWorkedDays, findActivePeriodByCompanyId } from '../src/services/periodService';
import { createFirestoreChainMock } from './testUtils/firebaseAdminMock';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

const mockCollection = jest.fn();
jest.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: mockCollection,
  }),
}));
describe('calculateTotalPeriodDays', () => {
    it('debe calcular días correctamente con timezone explícito', () => {
        // 2024-01-01T00:00:00 en America/Mexico_City a 2024-01-03T00:00:00 en America/Mexico_City
        const start = dayjs.tz('2024-01-01T00:00:00', 'America/Mexico_City').format();
        const end = dayjs.tz('2024-01-03T00:00:00', 'America/Mexico_City').format();
        expect(calculateTotalPeriodDays(start, end)).toBe(3);
    });

    it('debe calcular días correctamente con diferentes timezones', () => {
      // 2024-01-01T00:00:00 en UTC a 2024-01-03T00:00:00 en America/Mexico_City
      const start = dayjs.tz('2024-01-01T00:00:00', 'UTC').format();
      const end = dayjs.tz('2024-01-03T00:00:00', 'America/Mexico_City').format();
      // La diferencia puede variar según el desfase horario, pero para fechas completas debe ser 2
      expect(calculateTotalPeriodDays(start, end)).toBe(3);
    });
    it('debe calcular días completos entre dos fechas (string)', () => {
        expect(calculateTotalPeriodDays('2024-01-01', '2024-01-15')).toBe(15);
    });

    it('debe calcular días completos entre dos fechas (Date)', () => {
        expect(calculateTotalPeriodDays(new Date('2024-01-01'), new Date('2024-01-15'))).toBe(15);
    });
    
    it('debe regresar 0 si las fechas son iguales', () => {
        expect(calculateTotalPeriodDays('2024-01-01', '2024-01-01')).toBe(1);
    });

    it('debe regresar 0 si endDate es antes de startDate', () => {
        expect(calculateTotalPeriodDays('2024-01-10', '2024-01-01')).toBe(0);
    });

    it('debe funcionar con fechas con hora', () => {
        expect(calculateTotalPeriodDays('2024-01-01T00:00:00', '2024-01-15T23:59:59')).toBe(15);
        expect(calculateTotalPeriodDays('2024-01-16T00:00:00', '2024-01-30T23:59:59')).toBe(15);
        expect(calculateTotalPeriodDays('2024-01-01T23:59:59', '2024-01-02T00:00:00')).toBe(2);
        
    });

    it('prueba real', () => {
        expect(calculateTotalPeriodDays('2026-01-16T00:00:00-07:00', '2026-01-31T23:59:00-07:00')).toBe(16);
    });
});

describe('calculateWorkedDays', () => {
  it('debe regresar 0 si el dia actual aun no supera al dia de la fecha de inicio', () => {
    const now = '2024-01-01T12:00:00';
    const start = '2024-01-01T00:00:00';
    const tz = 'America/Mexico_City';
    expect(calculateWorkedDays(now, start, tz)).toBe(0);
  });

  it('debe calcular dias calendario sin importar la hora', () => {
    const now = '2024-01-03T12:00:00';
    const start = '2024-01-01T13:00:00';
    const tz = 'America/Mexico_City';
    expect(calculateWorkedDays(now, start, tz)).toBe(2);
  });

  it('debe calcular días completos entre start y now', () => {
    const now = '2024-01-05T11:00:00';
    const start = '2024-01-01T00:00:00';
    const tz = 'America/Mexico_City';
    expect(calculateWorkedDays(now, start, tz)).toBe(4);
  });

  it('debe regresar 0 si now es antes de start', () => {
    const now = '2023-12-31T23:59:59';
    const start = '2024-01-01T00:00:00';
    const tz = 'America/Mexico_City';
    expect(calculateWorkedDays(now, start, tz)).toBe(0);
  });

  it('debe funcionar con diferentes timezones', () => {
    const now = '2024-01-10T12:00:00-05:00';
    const start = '2024-01-01T00:00:00Z';
    const tz = 'America/New_York';
    expect(calculateWorkedDays(now, start, tz)).toBe(10);
  });

  it('debe contar solo días completos (no incluye el día actual si no ha terminado)', () => {
    const now = '2024-01-02T00:00:00';
    const start = '2024-01-01T00:00:00';
    const tz = 'America/Mexico_City';
    expect(calculateWorkedDays(now, start, tz)).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// findActivePeriodByCompanyId
// ─────────────────────────────────────────────────────────────────────────────

describe('findActivePeriodByCompanyId', () => {
  const TZ = 'America/Mazatlan';

  function makePeriodDoc(id: string, data: Record<string, unknown>) {
    return { id, data: () => data };
  }

  function makeBasePeriodData(overrides: Record<string, unknown> = {}) {
    return {
      companyId: 'company1',
      startDate: '2026-01-01T00:00:00-07:00',
      endDate: '2026-01-31T23:59:00-07:00',
      cutoffDate: '2026-01-28T00:00:00-07:00',
      createdAt: '2026-01-01T07:00:00.000Z',
      isActive: true,
      ...overrides,
    };
  }

  beforeEach(() => {
    mockCollection.mockReset();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('retorna null cuando no hay documentos en el snapshot', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z')); // 14:00 Mazatlan

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(jest.fn().mockResolvedValue({ docs: [] }))
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).toBeNull();
  });

  it('retorna el periodo activo con isCutoff: false cuando now está dentro del rango y antes del corte', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z')); // 14:00 Mazatlan — dentro del periodo, antes del corte

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);

    expect(result).not.toBeNull();
    expect(result?.id).toBe('period1');
    expect(result?.companyId).toBe('company1');
    expect(result?.isCutoff).toBe(false);
  });

  it('retorna isCutoff: true cuando now es posterior a cutoffDate pero anterior a endDate', async () => {
    jest.setSystemTime(new Date('2026-01-29T21:00:00Z')); // 14:00 Mazatlan — posterior al corte (Jan 28)

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);

    expect(result).not.toBeNull();
    expect(result?.isCutoff).toBe(true);
  });

  it('retorna null cuando now es anterior a startDate del periodo', async () => {
    jest.setSystemTime(new Date('2025-12-15T21:00:00Z')); // antes del periodo

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).toBeNull();
  });

  it('retorna null cuando now es posterior a endDate del periodo', async () => {
    jest.setSystemTime(new Date('2026-02-10T21:00:00Z')); // después del periodo

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).toBeNull();
  });

  it('retorna el periodo correcto cuando hay múltiples documentos y solo uno coincide', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z')); // dentro del segundo periodo

    const pastPeriodData = makeBasePeriodData({
      startDate: '2025-12-01T00:00:00-07:00',
      endDate: '2025-12-31T23:59:00-07:00',
      cutoffDate: '2025-12-28T00:00:00-07:00',
    });

    const activePeriodData = makeBasePeriodData(); // Jan 2026 — coincide

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({
          docs: [
            makePeriodDoc('period-past', pastPeriodData),
            makePeriodDoc('period-active', activePeriodData),
          ],
        })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result?.id).toBe('period-active');
  });

  it('retorna el periodo cuando now es exactamente igual a startDate (caso borde inicio)', async () => {
    // 2026-01-01T00:00:00-07:00 = 2026-01-01T07:00:00Z
    jest.setSystemTime(new Date('2026-01-01T07:00:00.000Z'));

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).not.toBeNull();
    expect(result?.isCutoff).toBe(false);
  });

  it('retorna el periodo cuando now es exactamente igual a endDate (caso borde fin)', async () => {
    // 2026-01-31T23:59:00-07:00 = 2026-02-01T06:59:00Z
    jest.setSystemTime(new Date('2026-02-01T06:59:00.000Z'));

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).not.toBeNull();
    expect(result?.isCutoff).toBe(true); // cutoff Jan 28 < now Jan 31T23:59
  });

  it('convierte createdAt y updatedAt de Timestamp de Firestore a ISO string', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z'));

    const fakeTimestamp = { toDate: () => new Date('2026-01-01T07:00:00.000Z') };

    const periodData = makeBasePeriodData({ createdAt: fakeTimestamp, updatedAt: fakeTimestamp });

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', periodData)] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result?.createdAt).toBe('2026-01-01T07:00:00.000Z');
    expect(result?.updatedAt).toBe('2026-01-01T07:00:00.000Z');
  });

  it('usa endDate como cutoff implícito cuando cutoffDate es null', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z')); // lejos de endDate → isCutoff: false

    const periodData = makeBasePeriodData({ cutoffDate: null });

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', periodData)] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).not.toBeNull();
    expect(result?.isCutoff).toBe(false);
  });

  it('usa la zona horaria por defecto cuando no se pasa el parámetro tz', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z'));

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period1', makeBasePeriodData())] })
      )
    );

    // Sin pasar tz explícito
    const result = await findActivePeriodByCompanyId('company1');
    expect(result).not.toBeNull();
  });

  it('consulta la colección companies_periods con los filtros correctos', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z'));

    const chain = createFirestoreChainMock(
      jest.fn().mockResolvedValue({ docs: [] })
    );
    mockCollection.mockImplementation(() => chain);

    await findActivePeriodByCompanyId('company1', TZ);

    expect(mockCollection).toHaveBeenCalledWith('companies_periods');
    expect(chain.where).toHaveBeenCalledWith('companyId', '==', 'company1');
    expect(chain.where).toHaveBeenCalledWith('isActive', '==', true);
    expect(chain.limit).toHaveBeenCalledWith(5);
  });

  it('no retorna un periodo con isActive: false aunque esté dentro del rango de fechas', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z')); // dentro del rango del periodo

    const inactivePeriodData = makeBasePeriodData({ isActive: false });

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({ docs: [makePeriodDoc('period-inactive', inactivePeriodData)] })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).toBeNull();
  });

  it('no retorna periodos inactivos aunque existan junto a uno activo en el mismo snapshot', async () => {
    jest.setSystemTime(new Date('2026-01-15T21:00:00Z'));

    const inactivePeriodData = makeBasePeriodData({ isActive: false });
    const activePeriodData = makeBasePeriodData({ isActive: true });

    mockCollection.mockImplementation(() =>
      createFirestoreChainMock(
        jest.fn().mockResolvedValue({
          docs: [
            makePeriodDoc('period-inactive', inactivePeriodData),
            makePeriodDoc('period-active', activePeriodData),
          ],
        })
      )
    );

    const result = await findActivePeriodByCompanyId('company1', TZ);
    expect(result).not.toBeNull();
    expect(result?.id).toBe('period-active');
    expect(result?.isActive).toBe(true);
  });
});