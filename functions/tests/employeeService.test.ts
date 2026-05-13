import { calculateMaxAllowedToRequest, findActiveEmployeeByEmail } from '../src/services/employeeService';
import { createFirestoreChainMock } from './testUtils/firebaseAdminMock';
describe('calculateMaxAllowedToRequest', () => {
  it('debe calcular correctamente el máximo permitido con valores enteros', () => {
    const result = calculateMaxAllowedToRequest(50, 10000, 30, 15, 0);
    // 50% de 10000 = 5000, diario = 166.666..., 15 días = 2500, solicitado = 0
    expect(result).toBeCloseTo(2500, 2);
  });

  it('debe restar el total solicitado en el periodo', () => {
    const result = calculateMaxAllowedToRequest(50, 10000, 30, 15, 500);
    // 2500 - 500 = 2000
    expect(result).toBeCloseTo(2000, 2);
  });

  it('debe regresar 0 si el resultado es negativo', () => {
    const result = calculateMaxAllowedToRequest(50, 10000, 30, 15, 3000);
    // 2500 - 3000 = -500 => 0
    expect(result).toBe(0);
  });

  it('debe manejar decimales correctamente', () => {
    const result = calculateMaxAllowedToRequest(33.33, 12345.67, 28, 10, 100.5);
    // Cálculo manual para verificar precisión
    expect(result).toBeCloseTo(1369.08, 2);
  });

  it('debe regresar 0 si workedDays es 0', () => {
    const result = calculateMaxAllowedToRequest(50, 10000, 30, 0, 0);
    expect(result).toBe(0);
  });

  it('debe regresar 0 si wageAccessPercentageLimit es 0', () => {
    const result = calculateMaxAllowedToRequest(0, 10000, 30, 15, 0);
    expect(result).toBe(0);
  });

  it('debe regresar 0 si netSalary es 0', () => {
    const result = calculateMaxAllowedToRequest(50, 0, 30, 15, 0);
    expect(result).toBe(0);
  });

  it('debe regresar 0 si totalPeriodDays es 0', () => {
    const result = calculateMaxAllowedToRequest(50, 10000, 0, 15, 0);
    expect(result).toBe(0);
  });

  it('prueba real', () => {
    const result = calculateMaxAllowedToRequest(40, 23000, 15, 7, 0);
    expect(result).toBeCloseTo(4293.33, 2);
  });
});


// Mock the entire firebase-admin module to prevent real initialization
const mockCollection = jest.fn();
jest.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: mockCollection
  })
}));

describe('findActiveEmployeeByEmail', () => {
  beforeEach(() => {
    mockCollection.mockReset();
  });

  it('debe regresar el empleado activo si existe', async () => {
    const mockEmployee = {
      id: 'emp1',
      nombreCompleto: 'Juan Perez',
      companyId: 'comp1',
      salarioNeto: 10000,
      isActive: true
    };
    // Simula un snapshot con un documento
    const mockGet = jest.fn().mockResolvedValue({
      empty: false,
      docs: [{ id: 'emp1', data: () => mockEmployee }]
    });
    mockCollection.mockImplementation(() => createFirestoreChainMock(mockGet));
    const result = await findActiveEmployeeByEmail('juan@correo.com');
    expect(result).toEqual({ ...mockEmployee, id: 'emp1' });
  });

  it('debe lanzar error si no se encuentra empleado', async () => {
    const mockGet = jest.fn().mockResolvedValue({ empty: true, docs: [] });
    mockCollection.mockImplementation(() => createFirestoreChainMock(mockGet));
    await expect(findActiveEmployeeByEmail('noexiste@correo.com')).rejects.toThrow('Empleado no encontrado');
  });
});
