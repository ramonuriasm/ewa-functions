## Comandos útiles

### Correr el emulador localmente (Firestore + Functions)

```
firebase emulators:start --only functions,firestore
```

### Deploy a producción (Cloud Functions)

```
firebase deploy --only functions
```
# EWA - Firebase Functions

Repositorio de ejemplo que contiene funciones Cloud Functions for Firebase (TypeScript), enfocadas en `https.onCall`.

Estructura principal:

- `functions/` - código de funciones (TypeScript)
  - `src/` - código fuente
  - `tests/` - tests unitarios (Jest)
  - `lib/` - salida compilada (generada por `tsc`)

Instrucciones rápidas:

1. Abrir una terminal en `functions`:

   ```powershell
   cd functions
   ```

2. Instalar dependencias:

   ```powershell
   npm install
   ```

3. Compilar (genera `lib/`):

   ```powershell
   npm run build
   ```

4. Ejecutar emulador de funciones (instala Firebase CLI globalmente si hace falta):

   ```powershell
   npm run serve
   ```

5. Ejecutar tests unitarios:

   ```powershell
   npm test
   ```

Notas:
- Reemplaza `your-project-id` en `.firebaserc` por tu ID de proyecto.
- No instalo dependencias automáticamente; tras crear el proyecto corre `npm install` dentro de `functions`.
