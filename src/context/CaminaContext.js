import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, Linking } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";

import { useAuth } from "./AuthContext";
import {
  escucharPasos,
  pasosEstimadosEnExpoGo,
  prepararSensorPasos,
} from "../utils/pasosCamina";
import {
  MAX_DISTANCIA_GUARDADA_CM,
  META_CM,
  cuentaInicial,
  distanciaDelRecorrido,
  posicionUtil,
  tramoValido,
} from "../utils/caminaCore";
import {
  prepararMision,
  sincronizarMision,
  canjearPremio,
} from "../services/caminaService";
import { avisarRecorrido } from "../services/notificacionesService";

const Contexto = createContext(null);

export function CaminaProvider({ children }) {
  const { cuenta } = useAuth();

  return (
    <Proveedor key={cuenta.uid} uid={cuenta.uid}>
      {children}
    </Proveedor>
  );
}

function Proveedor({ uid, children }) {
  const clave = `@inkapark/camina/v1/${uid}`;

  const [nube, setNube] = useState(cuentaInicial);
  const [cm, setCm] = useState(0);
  const [listo, setListo] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [caminando, setCaminando] = useState(false);
  const [mensaje, setMensaje] = useState("");
  const [pasos, setPasos] = useState(0);
  const [estadoPodometro, setEstadoPodometro] = useState("sin-iniciar");
  const [sensor, setSensor] = useState("Sin iniciar");
  const [velocidad, setVelocidad] = useState(null);
  const [precision, setPrecision] = useState(null);
  const [permiso, setPermiso] = useState(null);
  const [cerrada, setCerrada] = useState(false);

  const refCm = useRef(0);
  const montado = useRef(true);
  const bloqueo = useRef(false);
  const activa = useRef(false);
  const cargaEnCurso = useRef(false);
  const nubePreparada = useRef(false);
  const gps = useRef(null);
  const podometro = useRef(null);
  const generacion = useRef(0);
  const guardando = useRef(Promise.resolve());

  const persistir = useCallback(
    (valor) => {
      // Las escrituras locales se ejecutan en el mismo orden que las mediciones.
      const trabajo = guardando.current
        .catch(() => {})
        .then(() =>
          AsyncStorage.setItem(clave, JSON.stringify({ distanciaCm: valor }))
        );

      guardando.current = trabajo;

      trabajo.catch(() => {
        if (montado.current) {
          setMensaje(
            "No se pudo guardar el progreso local. Pausa y revisa el almacenamiento."
          );
        }
      });

      return trabajo;
    },
    [clave]
  );

  const detener = useCallback(() => {
    generacion.current += 1;
    activa.current = false;

    gps.current?.remove();
    gps.current = null;

    podometro.current?.remove();
    podometro.current = null;

    if (montado.current) {
      setCaminando(false);
      setVelocidad(null);
    }
  }, []);

  async function cargar() {
    if (cargaEnCurso.current || bloqueo.current || activa.current) return;

    cargaEnCurso.current = true;
    if (!listo) setCargando(true);

    try {
      const texto = await AsyncStorage.getItem(clave);
      const local = texto ? JSON.parse(texto).distanciaCm : 0;

      if (
        !Number.isInteger(local) ||
        local < 0 ||
        local > MAX_DISTANCIA_GUARDADA_CM
      ) {
        throw new Error("El progreso local tiene un formato inválido.");
      }

      if (!montado.current) return;

      // El progreso local de la meta antigua no completa automáticamente una misión.
      refCm.current = Math.max(refCm.current, local <= META_CM ? local : 0);
      setCm(refCm.current);
      setListo(true);
      setCargando(false);
    } catch (error) {
      if (montado.current) {
        setMensaje(error.message || "No se pudo recuperar el progreso local.");
        setCargando(false);
      }

      cargaEnCurso.current = false;
      return;
    }

    try {
      const cuenta = await prepararMision(uid);
      if (!montado.current) return;

      nubePreparada.current = true;

      // La lectura remota no pisa una caminata ni una transacción en curso.
      if (activa.current || bloqueo.current) return;

      refCm.current = Math.max(refCm.current, Math.min(cuenta.distanciaCm, META_CM));
      setCm(refCm.current);
      setNube(cuenta);
      await persistir(refCm.current);
    } catch {
      // La medición local sigue disponible. Sincronizar reintenta la conexión.
    } finally {
      cargaEnCurso.current = false;
    }
  }

  useEffect(() => {
    montado.current = true;
    cargar();

    return () => {
      montado.current = false;
      detener();
    };
  }, []);

  async function sincronizar() {
    if (!listo || bloqueo.current) return;

    bloqueo.current = true;
    setOcupado(true);

    try {
      await persistir(refCm.current);

      if (!nubePreparada.current) {
        await prepararMision(uid);
        nubePreparada.current = true;
      }

      const cuenta = await sincronizarMision(refCm.current, uid);
      if (!montado.current) return;

      refCm.current = Math.max(refCm.current, Math.min(cuenta.distanciaCm, META_CM));
      setCm(refCm.current);
      setNube(cuenta);

      if (cuenta.metaCompleta && !nube.metaCompleta) {
        void avisarRecorrido(uid, true).catch(() => {});
      }

      await persistir(refCm.current);

      if (montado.current) {
        setMensaje(
          cuenta.metaCompleta
            ? "¡Misión completada! Puedes canjear las recompensas que todavía no hayas reclamado."
            : "Progreso confirmado en Firebase."
        );
      }
    } catch (error) {
      if (montado.current) {
        setMensaje(
          error.code === "permission-denied"
            ? "Progreso local conservado. Firestore rechazó la sincronización. Revisa que tu proyecto tenga publicadas las reglas de la meta de 5 m."
            : "Progreso local conservado. No se pudo sincronizar: " +
              (error.message || "revisa Internet.")
        );
      }
    } finally {
      bloqueo.current = false;
      if (montado.current) setOcupado(false);
    }
  }

  async function pausar() {
    const estabaCaminando = activa.current;
    detener();

    if (estabaCaminando) {
      await sincronizar();
    }
  }

  const pausaRef = useRef(pausar);
  pausaRef.current = pausar;

  useEffect(() => {
    function revisarUbicacion() {
      Location.getForegroundPermissionsAsync()
        .then((respuesta) => {
          if (montado.current) setPermiso(respuesta);
        })
        .catch(() => {});
    }

    revisarUbicacion();

    const suscripcion = AppState.addEventListener("change", (estado) => {
      if (estado === "background" && activa.current) {
        pausaRef.current();
      } else if (estado === "active") {
        revisarUbicacion();
      }
    });

    return () => suscripcion.remove();
  }, []);

  async function pedirUbicacion(vigente = () => montado.current) {
    let respuesta = await Location.getForegroundPermissionsAsync();
    if (!vigente()) return null;

    if (!respuesta.granted && respuesta.canAskAgain) {
      respuesta = await Location.requestForegroundPermissionsAsync();
    }
    if (!vigente()) return null;

    setPermiso(respuesta);
    return respuesta;
  }

  async function solicitarUbicacion() {
    if (bloqueo.current || activa.current) return;

    bloqueo.current = true;
    setOcupado(true);

    try {
      const respuesta = await pedirUbicacion();
      if (!respuesta) return;

      if (!respuesta.granted && !respuesta.canAskAgain) {
        abrirAjustes();
      } else if (!respuesta.granted) {
        setMensaje("Necesitamos ubicación para medir con GPS.");
      } else if (!(await Location.hasServicesEnabledAsync())) {
        setMensaje("Enciende la ubicación del teléfono para usar el GPS.");
      } else {
        setMensaje("");
      }
    } catch {
      if (montado.current) {
        setMensaje("No se pudo comprobar el permiso de ubicación.");
      }
    } finally {
      bloqueo.current = false;
      if (montado.current) setOcupado(false);
    }
  }

  async function prepararPasos(vigente) {
    let estado = "no-disponible";

    try {
      estado = await prepararSensorPasos(vigente);
    } catch {
      // Si falla el sensor de pasos, la ubicación aún puede medir la caminata.
    }

    if (vigente()) setEstadoPodometro(estado);
    return estado;
  }

  async function solicitarPasos() {
    if (bloqueo.current || activa.current) return;

    bloqueo.current = true;
    setOcupado(true);

    try {
      const estado = await prepararPasos(() => montado.current);
      if (montado.current && estado === "bloqueado") abrirAjustes();
    } finally {
      bloqueo.current = false;
      if (montado.current) setOcupado(false);
    }
  }

  async function iniciar() {
    if (
      !listo ||
      bloqueo.current ||
      activa.current ||
      refCm.current >= META_CM
    ) {
      return;
    }

    bloqueo.current = true;
    setOcupado(true);
    setMensaje("");

    const version = ++generacion.current;
    const vigente = () => montado.current && version === generacion.current;
    const enRecorrido = () =>
      vigente() && activa.current && AppState.currentState !== "background";

    try {
      let gpsDisponible = false;
      let avisoGps = "Enciende el GPS o permite el acceso al podómetro.";

      try {
        const respuesta = await pedirUbicacion(vigente);
        if (!respuesta) return;

        if (respuesta.granted) {
          gpsDisponible = await Location.hasServicesEnabledAsync();
        } else {
          avisoGps = respuesta.canAskAgain
            ? "Necesitamos ubicación o acceso al podómetro para medir el recorrido."
            : "Activa la ubicación desde Ajustes o permite el acceso al podómetro.";
        }
      } catch {
        avisoGps =
          "No se pudo acceder a la ubicación. Revisa los permisos de movimiento y ubicación.";
      }

      if (!vigente()) return;

      const modoPasos = await prepararPasos(vigente);
      if (!vigente()) return;

      let podometroDisponible = modoPasos === "activo" || modoPasos === "estimado";

      if (!gpsDisponible && !podometroDisponible) throw new Error(avisoGps);
      if (AppState.currentState === "background") {
        throw new Error("Vuelve a la app y pulsa Iniciar para continuar.");
      }

      const cmIniciales = refCm.current;
      const pasosPrevios = pasos;
      const inicio = Date.now();
      let cmGps = 0;
      let pasosRecorrido = 0;
      let anterior = null;

      function acreditar() {
        const valor = distanciaDelRecorrido(
          cmIniciales,
          Math.floor(cmGps),
          pasosRecorrido
        );

        if (valor <= refCm.current) return;

        refCm.current = valor;
        setCm(valor);
        persistir(valor);

        if (valor === META_CM) {
          detener();
          if (!bloqueo.current) void sincronizar();
        }
      }

      setPrecision(null);
      setVelocidad(null);
      activa.current = true;
      setCaminando(true);

      if (podometroDisponible) {
        try {
          podometro.current = escucharPasos(modoPasos, (steps) => {
            if (
              !enRecorrido() ||
              !Number.isSafeInteger(steps) ||
              steps <= pasosRecorrido
            ) {
              return;
            }

            pasosRecorrido = steps;
            setPasos(pasosPrevios + steps);
            acreditar();
          });
        } catch {
          podometroDisponible = false;
          setEstadoPodometro("no-disponible");
        }
      }

      if (!gpsDisponible && !podometroDisponible) throw new Error(avisoGps);

      setSensor(
        gpsDisponible
          ? (podometroDisponible ? "Pasos activos · buscando GPS" : "Buscando señal GPS…")
          : "Distancia estimada con tus pasos"
      );

      if (gpsDisponible) {
        function falloGps() {
          if (!enRecorrido() || !gpsDisponible) return;

          gpsDisponible = false;
          gps.current?.remove();
          gps.current = null;
          setPrecision(null);
          setVelocidad(null);

          if (podometroDisponible) {
            setSensor("Distancia estimada con tus pasos");
            return;
          }

          setSensor("Sin señal GPS");
          void pausaRef.current().then(() => {
            if (montado.current && !activa.current) {
              setMensaje("Se interrumpió el GPS. Revisa la ubicación y vuelve a iniciar.");
            }
          });
        }

        Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 1000,
            distanceInterval: 0,
            mayShowUserSettingsDialog: true,
          },
          (posicion) => {
            if (!enRecorrido() || !gpsDisponible || posicion.timestamp < inicio) {
              return;
            }

            const util = posicionUtil(posicion);
            setPrecision(util ? posicion.coords.accuracy : null);
            setSensor(
              util
                ? (podometroDisponible ? "GPS y pasos activos" : "GPS activo")
                : (podometroDisponible
                  ? "GPS impreciso · estimando con tus pasos"
                  : "Esperando una señal GPS más precisa…")
            );

            const tramo = tramoValido(anterior, posicion);

            if (tramo.reiniciar) {
              anterior = util ? posicion : null;
              setVelocidad(null);
            }

            if (tramo.metros > 0) {
              const segundos = (posicion.timestamp - anterior.timestamp) / 1000;
              setVelocidad(tramo.metros / segundos * 3.6);
              anterior = posicion;
              cmGps += tramo.metros * 100;
              acreditar();
            }
          },
          falloGps
        )
          .then((suscripcion) => {
            if (enRecorrido() && gpsDisponible) {
              gps.current = suscripcion;
            } else {
              suscripcion.remove();
            }
          })
          .catch(falloGps);
      }

      if (enRecorrido()) void avisarRecorrido(uid, false).catch(() => {});
    } catch (error) {
      if (vigente()) {
        detener();
        setMensaje(error.message || "No se pudo iniciar el recorrido.");
      }
    } finally {
      bloqueo.current = false;

      if (montado.current) {
        setOcupado(false);
        if (refCm.current >= META_CM && !activa.current) void sincronizar();
      }
    }
  }

  async function canjear(id) {
    if (!listo) {
      return { ok: false, mensaje: "Todavía estamos preparando tu misión." };
    }
    if (bloqueo.current) {
      return { ok: false, mensaje: "Espera a que termine la operación anterior." };
    }
    if (activa.current) {
      return { ok: false, mensaje: "Pausa la caminata antes de canjear." };
    }

    bloqueo.current = true;
    setOcupado(true);
    setMensaje("");

    try {
      await persistir(refCm.current);
      const sincronizada = await sincronizarMision(refCm.current, uid);

      if (montado.current) {
        setNube(sincronizada);
        refCm.current = Math.max(
          refCm.current,
          Math.min(sincronizada.distanciaCm, META_CM)
        );
        setCm(refCm.current);
      }

      const respuesta = await canjearPremio(id, uid);
      const cuenta = respuesta.cuenta;

      if (montado.current) {
        setNube(cuenta);
        refCm.current = Math.max(refCm.current, Math.min(cuenta.distanciaCm, META_CM));
        setCm(refCm.current);

        setMensaje(
          respuesta.repetido
            ? "Esta recompensa ya estaba canjeada. Su código está en Mis cupones."
            : "¡Recompensa canjeada! Encontrarás su código en Mis cupones."
        );
      }

      return { ok: true, codigo: respuesta.codigo, repetido: respuesta.repetido };
    } catch (error) {
      console.error(
        "Error al canjear recompensa:",
        error.code || "sin-codigo",
        error.message
      );

      const texto = error.code === "permission-denied"
        ? "No se pudo autorizar el canje. Comprueba que las reglas de misión y cupones estén publicadas."
        : error.message || "No se pudo confirmar el canje. Comprueba tu conexión.";

      if (montado.current) setMensaje(texto);
      return { ok: false, mensaje: texto };
    } finally {
      bloqueo.current = false;
      if (montado.current) setOcupado(false);
    }
  }

  function abrirAjustes() {
    Linking.openSettings().catch(() => {
      setMensaje("No se pudieron abrir Ajustes.");
    });
  }

  return (
    <Contexto.Provider
      value={{
        nube,
        cm,
        listo,
        cargando,
        ocupado,
        caminando,
        mensaje,
        pasos,
        estadoPodometro,
        pasosEstimadosEnExpoGo,
        sensor,
        velocidad,
        precision,
        permiso,
        invitacion: listo && !cerrada && cm < META_CM && !nube.metaCompleta,
        cerrarInvitacion: () => setCerrada(true),
        cargar,
        solicitarUbicacion,
        solicitarPasos,
        iniciar,
        pausar,
        sincronizar,
        canjear,
        abrirAjustes,
      }}
    >
      {children}
    </Contexto.Provider>
  );
}

export function useCamina() {
  const valor = useContext(Contexto);

  if (!valor) {
    throw new Error("Falta CaminaProvider en MainTabs.");
  }

  return valor;
}