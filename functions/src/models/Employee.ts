export interface Employee {
  id: string;
  nombreCompleto: string; // Debe cambiarse a fullName en el futuro
  email: string;
  isActive: boolean;
  salarioNeto: number; // Debe cambiarse a netSalary en el futuro
  companyId: string;
  rfc: string;
  nss: string; // Debe agregarse logica para almancenar este campo
}
