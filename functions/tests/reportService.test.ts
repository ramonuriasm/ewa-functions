import { getCollectionReportData } from '../src/services/reportService';
import * as companyService from '../src/services/companyService';
import { TransactionFeeType } from '../src/models/TransactionFee';

// Mock companyService
jest.mock('../src/services/companyService');

// Mock firebase-admin
const mockCollection = jest.fn();
const mockDoc = jest.fn();

jest.mock('firebase-admin', () => ({
  firestore: jest.fn(() => ({
    collection: mockCollection,
  })),
}));

describe('getCollectionReportData', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('debe generar el reporte correctamente con transacciones y fees DISBURSED', async () => {
    const periodId = 'period123';
    const companyId = 'company123';

    // Mock de la compañía
    const mockCompany = {
      id: companyId,
      name: 'Empresa Test',
      transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
      transactionFeeAmount: 50,
      transactionFeePercentage: 0,
      isActive: true,
      cutoffDays: 5,
      wageAccessPercentageLimit: 40,
      paymentFrequency: 'BIWEEKLY' as any,
      createdAt: '2026-01-01',
      createdBy: 'admin',
    };
    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue(mockCompany);

    // Mock del periodo
    const mockPeriodDoc = {
      exists: true,
      id: periodId,
      data: () => ({
        companyId: companyId,
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      }),
    };

    // Mock de transacciones
    const mockTransactions = [
      {
        id: 'trans1',
        data: () => ({
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: '1000',
          status: 'DISBURSED',
          createdAt: '2026-02-05',
          createdBy: 'emp1',
        }),
      },
      {
        id: 'trans2',
        data: () => ({
          employeeId: 'emp2',
          companyId: companyId,
          periodId: periodId,
          amount: '1500',
          status: 'DISBURSED',
          createdAt: '2026-02-06',
          createdBy: 'emp2',
        }),
      },
      {
        id: 'trans3',
        data: () => ({
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: '500',
          status: 'REQUEST',
          createdAt: '2026-02-07',
          createdBy: 'emp1',
        }),
      },
    ];

    // Mock de fees
    const mockFees = [
      {
        id: 'fee1',
        data: () => ({
          transactionId: 'trans1',
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: '50',
          status: 'DISBURSED',
          transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
          transactionFeeAmount: '50',
          transactionFeePercentage: '0',
          createdAt: '2026-02-05',
          createdBy: 'system',
        }),
      },
      {
        id: 'fee2',
        data: () => ({
          transactionId: 'trans2',
          employeeId: 'emp2',
          companyId: companyId,
          periodId: periodId,
          amount: '50',
          status: 'DISBURSED',
          transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
          transactionFeeAmount: '50',
          transactionFeePercentage: '0',
          createdAt: '2026-02-06',
          createdBy: 'system',
        }),
      },
      {
        id: 'fee3',
        data: () => ({
          transactionId: 'trans3',
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: '50',
          status: 'PENDING',
          transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
          transactionFeeAmount: '50',
          transactionFeePercentage: '0',
          createdAt: '2026-02-07',
          createdBy: 'system',
        }),
      },
    ];

    // Mock de empleados
    const mockEmployee1Doc = {
      exists: true,
      id: 'emp1',
      data: () => ({
        nombreCompleto: 'Juan Pérez',
        email: 'juan@test.com',
        isActive: true,
        salarioNeto: 10000,
        companyId: companyId,
        rfc: 'JUAP850101XXX',
        nss: '12345678901',
      }),
    };

    const mockEmployee2Doc = {
      exists: true,
      id: 'emp2',
      data: () => ({
        nombreCompleto: 'Ana García',
        email: 'ana@test.com',
        isActive: true,
        salarioNeto: 15000,
        companyId: companyId,
        rfc: 'ANAG900202YYY',
        nss: '98765432109',
      }),
    };

    // Setup de mocks en cadena
    const mockTransactionsGet = jest.fn().mockResolvedValue({
      docs: mockTransactions,
    });
    const mockFeesGet = jest.fn().mockResolvedValue({
      docs: mockFees,
    });
    const mockTransactionsWhere = jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        get: mockTransactionsGet,
      }),
    });
    const mockFeesWhere = jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        get: mockFeesGet,
      }),
    });

    mockDoc.mockImplementation((docId: string) => {
      if (docId === periodId) {
        return {
          get: jest.fn().mockResolvedValue(mockPeriodDoc),
        };
      }
      if (docId === 'emp1') {
        return {
          get: jest.fn().mockResolvedValue(mockEmployee1Doc),
        };
      }
      if (docId === 'emp2') {
        return {
          get: jest.fn().mockResolvedValue(mockEmployee2Doc),
        };
      }
      return {
        get: jest.fn().mockResolvedValue({ exists: false }),
      };
    });

    mockCollection.mockImplementation((collectionName: string) => {
      if (collectionName === 'companies_periods') {
        return {
          doc: mockDoc,
        };
      }
      if (collectionName === 'transactions') {
        return {
          where: mockTransactionsWhere,
        };
      }
      if (collectionName === 'transactions_fees') {
        return {
          where: mockFeesWhere,
        };
      }
      if (collectionName === 'employees') {
        return {
          doc: mockDoc,
        };
      }
      return {};
    });

    // Ejecutar la función
    const result = await getCollectionReportData(periodId, companyId);

    // Verificaciones
    expect(result.company).toEqual(mockCompany);
    expect(result.period.id).toBe(periodId);
    expect(result.employees).toHaveLength(2);

    // Verificar empleado 1 (Juan)
    const emp1Report = result.employees.find(e => e.rfc === 'JUAP850101XXX');
    expect(emp1Report).toBeDefined();
    expect(emp1Report!.nombreCompleto).toBe('Juan Pérez');
    expect(emp1Report!.transactionsByStatus.DISBURSED).toBe(1);
    expect(emp1Report!.transactionsByStatus.REQUEST).toBe(1);
    expect(emp1Report!.totalDisbursedAmount).toBe(1000);
    expect(emp1Report!.totalFees).toBe(50); // Solo fee DISBURSED

    // Verificar empleado 2 (Ana)
    const emp2Report = result.employees.find(e => e.rfc === 'ANAG900202YYY');
    expect(emp2Report).toBeDefined();
    expect(emp2Report!.nombreCompleto).toBe('Ana García');
    expect(emp2Report!.transactionsByStatus.DISBURSED).toBe(1);
    expect(emp2Report!.transactionsByStatus.REQUEST).toBe(0);
    expect(emp2Report!.totalDisbursedAmount).toBe(1500);
    expect(emp2Report!.totalFees).toBe(50);

    // Verificar resumen
    expect(result.summary.totalEmployees).toBe(2);
    expect(result.summary.transactionsByStatus.DISBURSED).toBe(2);
    expect(result.summary.transactionsByStatus.REQUEST).toBe(1);
    expect(result.summary.totalDisbursedAmount).toBe(2500);
    expect(result.summary.totalFeesToCollect).toBe(100); // Solo fees DISBURSED
  });

  it('debe lanzar error si el periodo no existe', async () => {
    const periodId = 'period_inexistente';
    const companyId = 'company123';

    const mockCompany = {
      id: companyId,
      name: 'Empresa Test',
      transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
      isActive: true,
    };
    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue(mockCompany);

    const mockPeriodDoc = {
      exists: false,
    };

    mockDoc.mockImplementation(() => ({
      get: jest.fn().mockResolvedValue(mockPeriodDoc),
    }));

    mockCollection.mockImplementation((collectionName: string) => {
      if (collectionName === 'companies_periods') {
        return { doc: mockDoc };
      }
      return {};
    });

    await expect(getCollectionReportData(periodId, companyId)).rejects.toThrow(
      'Periodo no encontrado'
    );
  });

  it('debe lanzar error si el periodo no pertenece a la compañía', async () => {
    const periodId = 'period123';
    const companyId = 'company123';
    const differentCompanyId = 'company456';

    const mockCompany = {
      id: companyId,
      name: 'Empresa Test',
      transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
      isActive: true,
    };
    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue(mockCompany);

    const mockPeriodDoc = {
      exists: true,
      id: periodId,
      data: () => ({
        companyId: differentCompanyId, // Diferente compañía
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      }),
    };

    mockDoc.mockImplementation(() => ({
      get: jest.fn().mockResolvedValue(mockPeriodDoc),
    }));

    mockCollection.mockImplementation((collectionName: string) => {
      if (collectionName === 'companies_periods') {
        return { doc: mockDoc };
      }
      return {};
    });

    await expect(getCollectionReportData(periodId, companyId)).rejects.toThrow(
      'El periodo no pertenece a la compañía especificada'
    );
  });

  it('debe manejar periodos sin transacciones', async () => {
    const periodId = 'period123';
    const companyId = 'company123';

    const mockCompany = {
      id: companyId,
      name: 'Empresa Test',
      transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
      isActive: true,
    };
    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue(mockCompany);

    const mockPeriodDoc = {
      exists: true,
      id: periodId,
      data: () => ({
        companyId: companyId,
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      }),
    };

    mockDoc.mockImplementation(() => ({
      get: jest.fn().mockResolvedValue(mockPeriodDoc),
    }));

    const mockTransactionsGet = jest.fn().mockResolvedValue({ docs: [] });
    const mockFeesGet = jest.fn().mockResolvedValue({ docs: [] });

    mockCollection.mockImplementation((collectionName: string) => {
      if (collectionName === 'companies_periods') {
        return { doc: mockDoc };
      }
      if (collectionName === 'transactions') {
        return {
          where: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              get: mockTransactionsGet,
            }),
          }),
        };
      }
      if (collectionName === 'transactions_fees') {
        return {
          where: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              get: mockFeesGet,
            }),
          }),
        };
      }
      return {};
    });

    const result = await getCollectionReportData(periodId, companyId);

    expect(result.employees).toHaveLength(0);
    expect(result.summary.totalEmployees).toBe(0);
    expect(result.summary.totalDisbursedAmount).toBe(0);
    expect(result.summary.totalFeesToCollect).toBe(0);
  });

  it('debe calcular correctamente fees con TRANSACTION_PERCENTAGE', async () => {
    const periodId = 'period123';
    const companyId = 'company123';

    const mockCompany = {
      id: companyId,
      name: 'Empresa Test',
      transactionFeeType: TransactionFeeType.TRANSACTION_PERCENTAGE,
      transactionFeeAmount: 0,
      transactionFeePercentage: 5,
      isActive: true,
    };
    (companyService.findActiveCompanyById as jest.Mock).mockResolvedValue(mockCompany);

    const mockPeriodDoc = {
      exists: true,
      id: periodId,
      data: () => ({
        companyId: companyId,
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      }),
    };

    const mockTransactions = [
      {
        id: 'trans1',
        data: () => ({
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: '1000',
          status: 'DISBURSED',
          createdAt: '2026-02-05',
          createdBy: 'emp1',
        }),
      },
    ];

    const mockFees = [
      {
        id: 'fee1',
        data: () => ({
          transactionId: 'trans1',
          employeeId: 'emp1',
          companyId: companyId,
          periodId: periodId,
          amount: 50, // 5% de 1000
          status: 'DISBURSED',
          transactionFeeType: TransactionFeeType.TRANSACTION_PERCENTAGE,
          transactionFeeAmount: 0,
          transactionFeePercentage: 5,
          createdAt: '2026-02-05',
          createdBy: 'system',
        }),
      },
    ];

    const mockEmployee1Doc = {
      exists: true,
      id: 'emp1',
      data: () => ({
        nombreCompleto: 'Juan Pérez',
        email: 'juan@test.com',
        isActive: true,
        salarioNeto: 10000,
        companyId: companyId,
        rfc: 'JUAP850101XXX',
        nss: '12345678901',
      }),
    };

    mockDoc.mockImplementation((docId: string) => {
      if (docId === periodId) {
        return { get: jest.fn().mockResolvedValue(mockPeriodDoc) };
      }
      if (docId === 'emp1') {
        return { get: jest.fn().mockResolvedValue(mockEmployee1Doc) };
      }
      return { get: jest.fn().mockResolvedValue({ exists: false }) };
    });

    mockCollection.mockImplementation((collectionName: string) => {
      if (collectionName === 'companies_periods') {
        return { doc: mockDoc };
      }
      if (collectionName === 'transactions') {
        return {
          where: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              get: jest.fn().mockResolvedValue({ docs: mockTransactions }),
            }),
          }),
        };
      }
      if (collectionName === 'transactions_fees') {
        return {
          where: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              get: jest.fn().mockResolvedValue({ docs: mockFees }),
            }),
          }),
        };
      }
      if (collectionName === 'employees') {
        return { doc: mockDoc };
      }
      return {};
    });

    const result = await getCollectionReportData(periodId, companyId);

    expect(result.summary.totalFeesToCollect).toBe(50);
    expect(result.employees[0].totalFees).toBe(50);
  });
});
