import * as admin from 'firebase-admin';
import { Company } from '../models/Company';

/**
 * Busca una compañia activa por ID y regresa la entidad completa (incluyendo el id).
 * @param id id de la compañia
 * @returns {Promise<Company>} Entidad completa de la compañia
 * @throws Error si no se encuentra el empleado
 */
export async function findActiveCompanyById(id: string): Promise<Company> {
	const doc = await admin.firestore().collection('companies').doc(id).get();
	if (!doc.exists) {
		throw new Error('Compañia no encontrada o inactiva');
	}
	const data = doc.data();
	if (!data || data.isActive !== true) {
		throw new Error('Compañia no encontrada o inactiva');
	}
	return {
		...data,
		id: doc.id,
		createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
		updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : data.updatedAt,
	} as Company;
}
