import { isRunningInExpoGo } from "expo";
import { Platform } from "react-native";
import { Accelerometer, Pedometer } from "expo-sensors";

export const pasosEstimadosEnExpoGo =
  Platform.OS === "android" && isRunningInExpoGo();

export async function prepararSensorPasos(vigente) {
  if (pasosEstimadosEnExpoGo) {
    return (await Accelerometer.isAvailableAsync())
      ? "estimado"
      : "no-disponible";
  }

  if (Platform.OS === "web" || !(await Pedometer.isAvailableAsync())) {
    return "no-disponible";
  }

  if (!vigente()) return "sin-iniciar";

  let permiso = await Pedometer.getPermissionsAsync();
  if (!vigente()) return "sin-iniciar";

  if (!permiso.granted && permiso.canAskAgain) {
    permiso = await Pedometer.requestPermissionsAsync();
  }

  if (permiso.granted) return "activo";
  return permiso.canAskAgain ? "sin-permiso" : "bloqueado";
}

export function crearEstimadorPasos() {
  let gravedad = null;
  let muestras = 0;
  let armado = true;
  let ultimoImpacto = null;
  let ritmoConfirmado = false;
  let pasos = 0;

  return ({ x, y, z, timestamp }) => {
    const magnitud = Math.hypot(x, y, z);
    if (!Number.isFinite(magnitud)) return pasos;

    gravedad = gravedad === null
      ? magnitud
      : gravedad + (magnitud - gravedad) * 0.08;

    muestras += 1;
    if (muestras <= 8) return pasos;

    const impulso = magnitud - gravedad;
    if (impulso < 0.05) armado = true;
    if (!armado || impulso < 0.15) return pasos;

    armado = false;
    if (impulso > 1.15) return pasos;

    const instante = Number.isFinite(timestamp) ? timestamp : Date.now() / 1000;
    const intervalo = ultimoImpacto === null ? Infinity : instante - ultimoImpacto;

    if (intervalo < 0.28) return pasos;
    ultimoImpacto = instante;

    if (intervalo > 1.1) {
      ritmoConfirmado = false;
      return pasos;
    }

    // Acredita el primer impacto cuando una segunda pisada confirma el ritmo.
    pasos += ritmoConfirmado ? 1 : 2;
    ritmoConfirmado = true;
    return pasos;
  };
}

export function escucharPasos(modo, recibirPasos) {
  if (modo === "activo") {
    return Pedometer.watchStepCount(({ steps }) => recibirPasos(steps));
  }

  const estimar = crearEstimadorPasos();
  Accelerometer.setUpdateInterval(40);
  return Accelerometer.addListener((muestra) => recibirPasos(estimar(muestra)));
}