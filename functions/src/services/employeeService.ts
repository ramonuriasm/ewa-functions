import Decimal from 'decimal.js';
import * as admin from 'firebase-admin';
import { Employee } from '../models/Employee';

/**
 * Busca un empleado activo por email y regresa la entidad completa (incluyendo el id).
 * @param email Email del empleado a buscar
 * @returns {Promise<{ id: string, [key: string]: any }>} Entidad completa del empleado
 * @throws Error si no se encuentra el empleado
 */
export async function findActiveEmployeeByEmail(email: string): Promise<Employee> {
	const snapshot = await admin.firestore().collection('employees')
		.where('email', '==', email)
		.where('isActive', '==', true)
		.limit(1)
		.get();
	if (snapshot.empty) {
		throw new Error('Empleado no encontrado');
	}
	const employeeDoc = snapshot.docs[0];
	const data = employeeDoc.data();
	return {
		id: employeeDoc.id,
		nombreCompleto: data.nombreCompleto,
		email: data.email,
		isActive: data.isActive,
		salarioNeto: data.salarioNeto,
		companyId: data.companyId,
		rfc: data.rfc,
		nss: data.nss,
	};
}

/**
 * Calcula el máximo permitido a solicitar para un empleado.
 * @param wageAccessPercentageLimit Porcentaje máximo permitido
 * @param netSalary Salario neto del empleado
 * @param totalPeriodDays Total de días en el periodo
 * @param workedDays Días trabajados
 * @param periodTotalRequests Total solicitado en el periodo
 * @returns number (decimal)
 */
export function calculateMaxAllowedToRequest(
	wageAccessPercentageLimit: number,
	netSalary: number,
	totalPeriodDays: number,
	workedDays: number,
	periodTotalRequests: number,
	pendingAmount: number = 0,
	pendingFee: number = 0,
): number {
	if (totalPeriodDays === 0 || workedDays === 0 || wageAccessPercentageLimit === 0 || netSalary === 0) {
		return 0;
	}
	const maxByPercentage = new Decimal(netSalary).mul(wageAccessPercentageLimit).div(100);
	const maxDailyByPercentage = maxByPercentage.div(totalPeriodDays);
	const accruedByDays = maxDailyByPercentage.mul(workedDays);
	const maxAllowed = Decimal.max(0, accruedByDays.sub(periodTotalRequests).sub(pendingAmount).sub(pendingFee));
	return maxAllowed.toNumber();
}
