import { v1HomeSummaryHandler, v1WageRequestHandler } from '../src/index';
import * as employeeService from '../src/services/employeeService';
import * as companyService from '../src/services/companyService';
import * as periodService from '../src/services/periodService';
import * as summaryService from '../src/services/earlyWageSummaryService';
import * as transactionService from '../src/services/transactionService';

const mockCollection = jest.fn();

jest.mock('firebase-admin', () => ({
  initializeApp: jest.fn(),
  firestore: jest.fn(() => ({
    collection: mockCollection,
  })),
}));

jest.mock('../src/services/employeeService', () => ({
  findActiveEmployeeByEmail: jest.fn(),
  calculateMaxAllowedToRequest: jest.fn(),
}));

jest.mock('../src/services/companyService', () => ({
  findActiveCompanyById: jest.fn(),
}));

jest.mock('../src/services/periodService', () => ({
  findActivePeriodByCompanyId: jest.fn(),
  calculateWorkedDays: jest.fn(),
  calculateTotalPeriodDays: jest.fn(),
}));

jest.mock('../src/services/earlyWageSummaryService', () => ({
  findEarlyWageSummary: jest.fn(),
}));

jest.mock('../src/services/transactionService', () => ({
  findPendingRequest: jest.fn(),
}));

function configureFirestoreMovements(options?: {
  transactionsGetError?: Error;
  transactionsDocs?: Array<{ id: string; data: () => Record<string, unknown> }>;
  feeDocs?: Array<{ id: string; data: () => Record<string, unknown> }>;
}) {
  const transactionsDocs = options?.transactionsDocs || [
    {
      id: 'tx_1',
      data: () => ({
        createdAt: '2026-03-06T10:00:00.000Z',
        amount: '1000',
        status: 'DISBURSED',
      }),
    },
  ];

  const feeDocs = options?.feeDocs || [
    {
      id: 'fee_1',
      data: () => ({
        amount: '25',
      }),
    },
  ];

  const transactionsChain: any = {};
  transactionsChain.where = jest.fn(() => transactionsChain);
  transactionsChain.orderBy = jest.fn(() => transactionsChain);
  transactionsChain.get = options?.transactionsGetError
    ? jest.fn().mockRejectedValue(options.transactionsGetError)
    : jest.fn().mockResolvedValue({
      docs: transactionsDocs,
      size: transactionsDocs.length,
    });

  const feesChain: any = {};
  feesChain.where = jest.fn(() => feesChain);
  feesChain.limit = jest.fn(() => feesChain);
  feesChain.get = jest.fn().mockResolvedValue({
    docs: feeDocs,
    empty: feeDocs.length === 0,
    size: feeDocs.length,
  });

  mockCollection.mockImplementation((collectionName: string) => {
    if (collectionName === 'transactions') {
      return transactionsChain;
    }

    if (collectionName === 'transactions_fees') {
      return feesChain;
    }

    return {};
  });
}

describe('v1HomeSummaryHandler', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    (employeeService.findActiveEmployeeByEmail as jest.Mock).mockResolvedValue({
      id: 'emp_1',
      nombreCompleto: 'Juan Perez',
      companyId: 'comp_1',
      salarioNeto: 10000,
    });

    (employeeService.calculateMaxAllowedToRequest as jest.Mock).mockImplementation(
      (_wageLimit: number, _netSalary: number, _totalDays: number, _workedDays: number, _periodTotal: number, pendingAmount = 0, pendingFee = 0) =>
        Math.max(0, 5000 - pendingAmount - pendingFee)
    );

    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue({
      id: 'comp_1',
      wageAccessPercentageLimit: 50,
      transactionFeeType: 'FIXED_AMOUNT',
      transactionFeeAmount: 100,
      transactionFeePercentage: 10,
      paymentFrequency: 'MONTHLY',
    });

    (periodService.findActivePeriodByCompanyId as jest.Mock).mockResolvedValue({
      id: 'period_1',
      startDate: '2026-03-01T00:00:00.000Z',
      endDate: '2026-03-15T23:59:59.000Z',
      isCutoff: false,
    });

    (periodService.calculateWorkedDays as jest.Mock).mockReturnValue(10);
    (periodService.calculateTotalPeriodDays as jest.Mock).mockReturnValue(15);

    (summaryService.findEarlyWageSummary as jest.Mock).mockResolvedValue({
      periodTotalRequests: 500,
    });

    (transactionService.findPendingRequest as jest.Mock).mockResolvedValue({
      amount: 200,
      createdAt: '2026-03-06T08:00:00.000Z',
    });

    configureFirestoreMovements();
  });

  it('debe regresar status y movements cuando todo sale bien', async () => {
    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );

    expect(result).toEqual({
      firstName: 'Juan',
      companyId: 'comp_1',
      transactionFeeType: 'FIXED_AMOUNT',
      transactionFeeAmount: 100,
      transactionFeePercentage: 10,
      paymentFrequency: 'MONTHLY',
      serviceAvailable: true,
      workedDays: 10,
      pendingRequest: 200,
      pendingRequestCreatedAt: '2026-03-06T08:00:00.000Z',
      maxAllowedToRequest: 4700,  // 5000 (calculated) - 200 (pending amount) - 100 (fixed fee)
      movements: [
        {
          date: '2026-03-06T10:00:00.000Z',
          amount: 1000,
          status: 'DISBURSED',
          fee: 25,
        },
      ],
    });
  });

  it('debe restar el monto del pendingRequest al maxAllowedToRequest', async () => {
    (transactionService.findPendingRequest as jest.Mock).mockResolvedValue({
      amount: 3000,
      createdAt: '2026-03-06T08:00:00.000Z',
    });
    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );
    // 5000 - 3000 (pending) - 100 (fixed fee) = 1900
    expect(result.maxAllowedToRequest).toBe(1900);
    expect(result.pendingRequest).toBe(3000);
  });

  it('debe regresar maxAllowedToRequest en 0 si el pendingRequest supera el máximo', async () => {
    (transactionService.findPendingRequest as jest.Mock).mockResolvedValue({
      amount: 8000,
      createdAt: '2026-03-06T08:00:00.000Z',
    });
    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );
    // 5000 - 8000 = -3000 => clamped to 0
    expect(result.maxAllowedToRequest).toBe(0);
  });

  it('debe regresar maxAllowedToRequest sin modificar si no hay pendingRequest', async () => {
    (transactionService.findPendingRequest as jest.Mock).mockResolvedValue(null);
    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );
    // No pending request => maxAllowedToRequest unchanged at 5000
    expect(result.maxAllowedToRequest).toBe(5000);
    expect(result.pendingRequest).toBeUndefined();
  });

  it('debe regresar movements en null cuando falla la consulta de movimientos', async () => {
    configureFirestoreMovements({
      transactionsGetError: new Error('firestore unavailable'),
    });

    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );

    expect(result.serviceAvailable).toBe(true);
    expect(result.movements).toBeNull();
    expect(result.maxAllowedToRequest).toBe(4700);  // 5000 - 200 (pending) - 100 (fixed fee from default mock)
  });

  it('debe regresar serviceAvailable en false y movements en null si no hay periodo activo', async () => {
    (periodService.findActivePeriodByCompanyId as jest.Mock).mockResolvedValue(null);

    const result = await v1HomeSummaryHandler(
      {},
      { auth: { token: { email: 'test@correo.com' } } } as any,
    );

    expect(result.serviceAvailable).toBe(false);
    expect(result.movements).toBeNull();
  });

  it('debe lanzar error si no hay email de usuario autenticado', async () => {
    await expect(v1HomeSummaryHandler({}, {} as any)).rejects.toThrow(
      'No se encontró email de usuario autenticado',
    );
  });
});

describe('v1WageRequestHandler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    { amount: Infinity, label: 'Infinity' },
    { amount: 1.001, label: 'más de 2 decimales' },
    { amount: 0.99, label: 'menor a 1 peso' },
  ])('debe rechazar montos inválidos: $label', async ({ amount }) => {
    await expect(
      v1WageRequestHandler(
        { amount },
        { auth: { token: { email: 'test@correo.com' }, uid: 'user_1' } } as any,
      ),
    ).rejects.toThrow('El monto solicitado no es válido');

    expect(employeeService.findActiveEmployeeByEmail).not.toHaveBeenCalled();
  });
});
