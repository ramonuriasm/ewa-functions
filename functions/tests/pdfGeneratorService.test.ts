import { generateCollectionReportPDF } from '../src/services/pdfGeneratorService';
import { CollectionReportData } from '../src/services/reportService';
import { TransactionFeeType } from '../src/models/TransactionFee';

describe('generateCollectionReportPDF', () => {
  it('debe generar un PDF válido con datos completos', async () => {
    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa de Prueba S.A.',
        transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
        transactionFeeAmount: 50,
        transactionFeePercentage: 0,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees: [
        {
          rfc: 'JUAP850101XXX',
          nombreCompleto: 'Juan Pérez García',
          transactionsByStatus: {
            REQUEST: 1,
            DISBURSED: 2,
            CANCELED: 0,
            REJECTED_BY_SYSTEM: 0,
            REJECTED_BY_ADMIN: 0,
          },
          totalDisbursedAmount: 2500,
          totalFees: 100,
        },
        {
          rfc: 'MARG900202YYY',
          nombreCompleto: 'María González López',
          transactionsByStatus: {
            REQUEST: 0,
            DISBURSED: 1,
            CANCELED: 1,
            REJECTED_BY_SYSTEM: 0,
            REJECTED_BY_ADMIN: 0,
          },
          totalDisbursedAmount: 1500,
          totalFees: 50,
        },
      ],
      summary: {
        totalEmployees: 2,
        transactionsByStatus: {
          REQUEST: 1,
          DISBURSED: 3,
          CANCELED: 1,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount: 4000,
        totalFeesToCollect: 150,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    // Verificar que se generó un buffer
    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(0);

    // Verificar que es un PDF válido (empieza con %PDF)
    const pdfHeader = pdfBuffer.toString('ascii', 0, 5);
    expect(pdfHeader).toBe('%PDF-');
  });

  it('debe generar PDF con lista vacía de empleados', async () => {
    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa Sin Transacciones',
        transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
        transactionFeeAmount: 50,
        transactionFeePercentage: 0,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees: [],
      summary: {
        totalEmployees: 0,
        transactionsByStatus: {
          REQUEST: 0,
          DISBURSED: 0,
          CANCELED: 0,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount: 0,
        totalFeesToCollect: 0,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(0);

    const pdfHeader = pdfBuffer.toString('ascii', 0, 5);
    expect(pdfHeader).toBe('%PDF-');
  });

  it('debe generar PDF con tipo de fee TRANSACTION_PERCENTAGE', async () => {
    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa Con Porcentaje',
        transactionFeeType: TransactionFeeType.TRANSACTION_PERCENTAGE,
        transactionFeeAmount: 0,
        transactionFeePercentage: 5,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees: [
        {
          rfc: 'TEST123456XXX',
          nombreCompleto: 'Empleado Test',
          transactionsByStatus: {
            REQUEST: 0,
            DISBURSED: 1,
            CANCELED: 0,
            REJECTED_BY_SYSTEM: 0,
            REJECTED_BY_ADMIN: 0,
          },
          totalDisbursedAmount: 1000,
          totalFees: 50,
        },
      ],
      summary: {
        totalEmployees: 1,
        transactionsByStatus: {
          REQUEST: 0,
          DISBURSED: 1,
          CANCELED: 0,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount: 1000,
        totalFeesToCollect: 50,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(0);
  });

  it('debe generar PDF con muchos empleados (paginación)', async () => {
    // Crear 50 empleados para probar la paginación
    const employees = Array.from({ length: 50 }, (_, i) => ({
      rfc: `RFC${i.toString().padStart(10, '0')}`,
      nombreCompleto: `Empleado Número ${i + 1}`,
      transactionsByStatus: {
        REQUEST: Math.floor(Math.random() * 3),
        DISBURSED: Math.floor(Math.random() * 5) + 1,
        CANCELED: Math.floor(Math.random() * 2),
        REJECTED_BY_SYSTEM: 0,
        REJECTED_BY_ADMIN: 0,
      },
      totalDisbursedAmount: (i + 1) * 100,
      totalFees: (i + 1) * 5,
    }));

    const totalDisbursedAmount = employees.reduce(
      (sum, emp) => sum + emp.totalDisbursedAmount,
      0
    );
    const totalFeesToCollect = employees.reduce((sum, emp) => sum + emp.totalFees, 0);

    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa Grande',
        transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
        transactionFeeAmount: 50,
        transactionFeePercentage: 0,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees,
      summary: {
        totalEmployees: 50,
        transactionsByStatus: {
          REQUEST: 20,
          DISBURSED: 150,
          CANCELED: 10,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount,
        totalFeesToCollect,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    // El PDF debería ser más grande con más empleados
    expect(pdfBuffer.length).toBeGreaterThan(5000);
  });

  it('debe manejar nombres muy largos sin errores', async () => {
    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa Con Nombre Muy Muy Muy Largo Que Podría Causar Problemas',
        transactionFeeType: TransactionFeeType.FIXED_AMOUNT,
        transactionFeeAmount: 50,
        transactionFeePercentage: 0,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees: [
        {
          rfc: 'RFC123456789XXX',
          nombreCompleto:
            'Juan Carlos Alberto Francisco de la Rosa Pérez García López Martínez',
          transactionsByStatus: {
            REQUEST: 0,
            DISBURSED: 1,
            CANCELED: 0,
            REJECTED_BY_SYSTEM: 0,
            REJECTED_BY_ADMIN: 0,
          },
          totalDisbursedAmount: 1000,
          totalFees: 50,
        },
      ],
      summary: {
        totalEmployees: 1,
        transactionsByStatus: {
          REQUEST: 0,
          DISBURSED: 1,
          CANCELED: 0,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount: 1000,
        totalFeesToCollect: 50,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(0);
  });

  it('debe manejar valores decimales correctamente', async () => {
    const mockReportData: CollectionReportData = {
      company: {
        id: 'company123',
        name: 'Empresa Test',
        transactionFeeType: TransactionFeeType.TRANSACTION_PERCENTAGE,
        transactionFeeAmount: 0,
        transactionFeePercentage: 3.5,
        isActive: true,
        cutoffDays: 5,
        wageAccessPercentageLimit: 40,
        paymentFrequency: 'BIWEEKLY' as any,
        createdAt: '2026-01-01',
        createdBy: 'admin',
      },
      period: {
        id: 'period123',
        companyId: 'company123',
        startDate: '2026-02-01',
        endDate: '2026-02-15',
        cutoffDate: '2026-02-10',
        createdAt: '2026-01-15',
        isActive: true,
      },
      generatedAt: '2026-02-15T10:30:00-07:00',
      employees: [
        {
          rfc: 'TEST123456XXX',
          nombreCompleto: 'Test Decimal',
          transactionsByStatus: {
            REQUEST: 0,
            DISBURSED: 1,
            CANCELED: 0,
            REJECTED_BY_SYSTEM: 0,
            REJECTED_BY_ADMIN: 0,
          },
          totalDisbursedAmount: 1234.56,
          totalFees: 43.21,
        },
      ],
      summary: {
        totalEmployees: 1,
        transactionsByStatus: {
          REQUEST: 0,
          DISBURSED: 1,
          CANCELED: 0,
          REJECTED_BY_SYSTEM: 0,
          REJECTED_BY_ADMIN: 0,
        },
        totalDisbursedAmount: 1234.56,
        totalFeesToCollect: 43.21,
      },
    };

    const pdfBuffer = await generateCollectionReportPDF(mockReportData);

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(0);
  });
});
