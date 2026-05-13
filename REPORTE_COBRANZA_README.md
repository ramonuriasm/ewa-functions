# Función: Reporte de Cobranza en PDF

## Descripción
Esta función genera un reporte en PDF con la información de cobranza de una compañía para un periodo específico.

## Endpoint
**Nombre:** `generateCollectionReport`  
**Tipo:** Firebase Cloud Function (Callable)  
**Requiere Autenticación:** Sí

## Parámetros

```typescript
{
  periodId: string,  // ID del periodo a reportar
  companyId: string  // ID de la compañía
}
```

## Respuesta

```typescript
{
  success: boolean,
  pdf: string,        // PDF en formato base64
  fileName: string,   // Nombre sugerido para el archivo
  reportData: {
    companyName: string,
    periodRange: string,
    totalFeesToCollect: number,
    totalEmployees: number
  }
}
```

## Contenido del Reporte

### 1. Información del Periodo
- **Periodo:** Rango de fechas (ej: "1 - 15 enero 2026")
- **Fecha de Corte:** Cutoff date del periodo
- **Fecha de Generación:** Timestamp de cuando se generó el reporte
- **Tipo de Fee:** "Tarifa Fija" o "% de Transacción"

### 2. Detalle por Empleado (Tabla)
Para cada empleado que realizó transacciones en el periodo:
- **RFC:** Identificador fiscal del empleado
- **Nombre Completo:** Nombre del empleado
- **Número de Transacciones por Status:** Conteo de transacciones REQUEST, DISBURSED, CANCELED, etc.
- **Monto Total Depositado:** Suma de transacciones en estado DISBURSED
- **Total Fees del Empleado:** Suma de fees en estado DISBURSED

### 3. Resumen Financiero
- **Total Empleados que Solicitaron:** Conteo único de empleados
- **Total Transacciones del Periodo por Estado:** Conteo por cada estado
- **Monto Total Desembolsado:** Suma total (solo DISBURSED)
- **Total Fees a Cobrar:** Monto más importante para cobranza (solo DISBURSED)

## Ejemplo de Uso (Frontend/Backoffice)

### JavaScript/TypeScript

```typescript
import { getFunctions, httpsCallable } from 'firebase/functions';

const functions = getFunctions();
const generateReport = httpsCallable(functions, 'generateCollectionReport');

async function downloadCollectionReport(periodId: string, companyId: string) {
  try {
    const result = await generateReport({ periodId, companyId });
    const data = result.data as any;
    
    // Convertir base64 a blob
    const byteCharacters = atob(data.pdf);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    const blob = new Blob([byteArray], { type: 'application/pdf' });
    
    // Crear enlace de descarga
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = data.fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
    
    console.log('Reporte generado:', data.reportData);
  } catch (error) {
    console.error('Error al generar reporte:', error);
  }
}

// Ejemplo de llamada
downloadCollectionReport('periodo-id-123', 'company-id-456');
```

### React Example

```typescript
import { getFunctions, httpsCallable } from 'firebase/functions';
import { useState } from 'react';

function CollectionReportButton({ periodId, companyId }: { periodId: string, companyId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDownload = async () => {
    setLoading(true);
    setError(null);
    
    try {
      const functions = getFunctions();
      const generateReport = httpsCallable(functions, 'generateCollectionReport');
      const result = await generateReport({ periodId, companyId });
      const data = result.data as any;
      
      // Convertir base64 a blob y descargar
      const byteCharacters = atob(data.pdf);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = data.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      
      alert(`Reporte generado exitosamente. Total a cobrar: $${data.reportData.totalFeesToCollect.toFixed(2)}`);
    } catch (err: any) {
      setError(err.message || 'Error al generar el reporte');
      console.error('Error:', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <button onClick={handleDownload} disabled={loading}>
        {loading ? 'Generando...' : 'Descargar Reporte PDF'}
      </button>
      {error && <p style={{ color: 'red' }}>{error}</p>}
    </div>
  );
}
```

## Notas Importantes

1. **Autenticación:** La función requiere que el usuario esté autenticado en Firebase.

2. **Permisos:** Asegúrate de configurar las reglas de seguridad apropiadas en Firebase.

3. **Tamaño del PDF:** Para periodos con muchos empleados, el PDF puede ser grande. La función maneja automáticamente la paginación.

4. **Estados de Transacción:** Solo las transacciones y fees en estado `DISBURSED` se cuentan en los totales financieros.

5. **Formato de Moneda:** Los montos se formatean en formato mexicano (MXN) con separadores de miles y dos decimales.

6. **Zona Horaria:** Las fechas se manejan en la zona horaria configurada (por defecto: America/Mazatlan).

## Despliegue

Para desplegar la función a Firebase:

```bash
cd functions
npm run build
firebase deploy --only functions:generateCollectionReport
```

## Testing Local

Para probar localmente con el emulador:

```bash
firebase emulators:start --only functions
```

Luego puedes llamar la función desde tu aplicación apuntando al emulador local.

## Manejo de Errores

La función puede devolver los siguientes errores:

- `unauthenticated`: Usuario no autenticado
- `invalid-argument`: Parámetros faltantes o inválidos (periodId o companyId)
- `internal`: Error al generar el reporte (puede incluir detalles en el mensaje)

Ejemplo de manejo de errores:

```typescript
try {
  const result = await generateReport({ periodId, companyId });
  // Procesar resultado...
} catch (error: any) {
  switch (error.code) {
    case 'unauthenticated':
      console.error('Usuario no autenticado');
      break;
    case 'invalid-argument':
      console.error('Parámetros inválidos:', error.message);
      break;
    case 'internal':
      console.error('Error interno:', error.message);
      break;
    default:
      console.error('Error desconocido:', error);
  }
}
```

## Archivos Creados

1. **`src/services/reportService.ts`** - Servicio para obtener datos del reporte
2. **`src/services/pdfGeneratorService.ts`** - Servicio para generar el PDF
3. **`src/index.ts`** - Se agregó la función `generateCollectionReport`

## Dependencias Agregadas

- `pdf-lib`: Librería moderna para generación de PDFs (compatible con Firebase Cloud Functions)
