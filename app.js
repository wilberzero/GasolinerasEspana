// El Ministerio movió la API a energia.serviciosmin.gob.es; el dominio antiguo
// responde 503 desde diciembre de 2026 y queda solo como reserva.
const URLS_PRECIOS = [
    'https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/',
    'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/'
];
const TIMEOUT_PRECIOS_MS = 45 * 1000; // la respuesta son varios MB: margen para redes móviles
const TTL_PRECIOS_MS = 10 * 60 * 1000;
const MOVIMIENTO_MINIMO_KM = 0.15; // desplazamiento a partir del cual se recalculan distancias

class GasolinerasApp {
    constructor() {
        this.mapa = null;
        this.marcadores = [];
        this.cache = { stamp: 0, data: null };
        this.descarga = null;       // descarga de precios en curso
        this.errorPrecios = false;
        this.ubicacion = null;      // centro de la búsqueda (GPS o dirección buscada)
        this.posicionGPS = null;    // última posición real del dispositivo
        this.usarGPS = true;        // false mientras se consulta una dirección buscada
        this.seguirMapa = true;     // false cuando el usuario mueve el mapa
        this.watchId = null;
        this.errorGPS = '';
        this.seleccionId = null;
        this.combustible = 'Precio Gasoleo A';
        this.radio = 5;
        this.direccionActual = '';
        this.colores = {
            'muy-barato': '#059669',
            'barato': '#84cc16',
            'medio': '#eab308',
            'caro': '#f97316',
            'muy-caro': '#dc2626'
        };
        this.keys = { fuel: 'fuel_pref', radio: 'radio_pref', loc: 'loc_prev' };
        this.currentZoom = 13;
        this.estacionesActuales = []; // AÑADIDO: Para guardar las estaciones actuales
        this.marcadorUsuario = null;
        this.circuloPrecisionUsuario = null;
        this.init();
    }

    init() {
        try {
            this.iniciarMapa();
            this.cargarPreferencias();
            this.vincularEventos();
            this.arranqueAutomatico();
        } catch (error) {
            console.error('Error en inicialización:', error);
            this.setInfo('❌ Error al iniciar. Prueba a recargar la página.');
        }
    }

    iniciarMapa() {
        this.mapa = L.map('mapa').setView([40.4168, -3.7038], 6);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap'
        }).addTo(this.mapa);
        this.mapa.zoomControl.setPosition('bottomleft');
        
        // CORREGIDO: Nueva lógica de transparencia para las 5 mejores
        this.mapa.on('zoomend', () => {
            this.currentZoom = this.mapa.getZoom();
            this.aplicarFiltrosZoomMapa();
        });

        // Si el usuario mueve el mapa, dejar de recentrarlo con cada posición GPS
        this.mapa.on('dragstart', () => { this.seguirMapa = false; });

        // NUEVO: Escuchar el click en cualquier zona vacía del mapa para deseleccionar
        this.mapa.on('click', () => {
            document.querySelectorAll('.gasolinera-card').forEach(c => c.classList.remove('selected'));
            this.marcadores.forEach(m => m.selected = false);
            this.seleccionId = null;
            this.mostrarResumen();
        });
    }

    // CORREGIDO: Mostrar solo las 20 mejores (más baratas y cercanas)
    aplicarFiltrosZoomMapa() {
        const zoom = this.currentZoom;
        
        if (zoom < 13) {
            // Calcular las 20 mejores estaciones (precio + distancia)
            const mejoresEstaciones = this.calcularMejoresEstaciones();
            
            this.marcadores.forEach(marker => {
                const esMejor = mejoresEstaciones.some(est => 
                    marker.id === est.id
                );
                const estaSeleccionado = marker.selected;
                
                if (esMejor || estaSeleccionado) {
                    // Mostrar normal las 5 mejores y las seleccionadas
                    if (!this.mapa.hasLayer(marker)) this.mapa.addLayer(marker);
                    const markerElement = marker.getElement();
                    if (markerElement) {
                        markerElement.style.opacity = '1';
                        markerElement.style.pointerEvents = 'auto';
                    }
                } else {
                    // COMPLETAMENTE OCULTAR del mapa para evitar colapso y saturación visual
                    if (this.mapa.hasLayer(marker)) this.mapa.removeLayer(marker);
                }
            });
        } else {
            // Con zoom alto, mostrar todos normalmente
            this.marcadores.forEach(marker => {
                if (!this.mapa.hasLayer(marker)) this.mapa.addLayer(marker);
                const markerElement = marker.getElement();
                if (markerElement) {
                    markerElement.style.opacity = '1';
                    markerElement.style.pointerEvents = 'auto';
                }
            });
        }
    }

    // NUEVA FUNCIÓN: Calcular las 20 mejores estaciones
    calcularMejoresEstaciones() {
        if (!this.estacionesActuales.length) return [];
        
        const precios = this.estacionesActuales.map(e => e.precio);
        const distancias = this.estacionesActuales.map(e => e.distancia);
        const precioMin = Math.min(...precios), precioMax = Math.max(...precios);
        const distMin = Math.min(...distancias), distMax = Math.max(...distancias);

        // Crear puntuación combinada: 70% precio + 30% distancia (menor = mejor)
        const estacionesConPuntuacion = this.estacionesActuales.map(est => {
            const precioPuntuacion = precioMax > precioMin ?
                (precioMax - est.precio) / (precioMax - precioMin) : 1;
            const distPuntuacion = distMax > distMin ?
                (distMax - est.distancia) / (distMax - distMin) : 1;

            // Puntuación combinada
            const puntuacionTotal = (precioPuntuacion * 0.7) + (distPuntuacion * 0.3);
            
            return { ...est, puntuacion: puntuacionTotal };
        });
        
        // Ordenar por puntuación descendente y tomar las 20 mejores
        return estacionesConPuntuacion
            .sort((a, b) => b.puntuacion - a.puntuacion)
            .slice(0, 20);
    }

    cargarPreferencias() {
        try {
            const fuel = localStorage.getItem(this.keys.fuel);
            if (fuel) this.combustible = fuel;
            const radio = localStorage.getItem(this.keys.radio);
            if (radio) {
                this.radio = parseInt(radio);
                document.getElementById('radioSlider').value = this.radio;
                document.getElementById('radioValue').textContent = `${this.radio} km`;
            }
            document.querySelectorAll('.fuel-chip').forEach(c => c.classList.toggle('active', c.dataset.fuel === this.combustible));
        } catch (error) {
            console.error('Error cargando preferencias:', error);
        }
    }

    guardarPreferencias() {
        try {
            localStorage.setItem(this.keys.fuel, this.combustible);
            localStorage.setItem(this.keys.radio, this.radio);
            if (this.ubicacion) localStorage.setItem(this.keys.loc, JSON.stringify(this.ubicacion));
        } catch (error) {
            console.error('Error guardando preferencias:', error);
        }
    }

    vincularEventos() {
        try {
            // Chips de combustible
            document.querySelectorAll('.fuel-chip').forEach(chip => chip.addEventListener('click', e => {
                document.querySelectorAll('.fuel-chip').forEach(c => c.classList.remove('active'));
                e.currentTarget.classList.add('active');
                this.combustible = e.currentTarget.dataset.fuel;
                this.guardarPreferencias();
                if (this.cache.data) this.procesar(this.cache.data);
            }));

            // Evento click para texto Radio para decrecer radio
            const radioLabel = document.querySelector('.radio-label');
            const radioValue = document.querySelector('.radio-value');
            if (radioLabel) {
                radioLabel.addEventListener('click', () => {
                    if (this.radio > 1) {
                        this.radio -= 1;
                        document.getElementById('radioSlider').value = this.radio;
                        document.getElementById('radioValue').textContent = `${this.radio} km`;
                        this.guardarPreferencias();
                        if (this.cache.data && this.ubicacion) this.procesar(this.cache.data);
                    }
                });
            }
            if (radioValue) {
                radioValue.addEventListener('click', () => {
                    if (this.radio < 60) {
                        this.radio += 1;
                        document.getElementById('radioSlider').value = this.radio;
                        document.getElementById('radioValue').textContent = `${this.radio} km`;
                        this.guardarPreferencias();
                        if (this.cache.data && this.ubicacion) this.procesar(this.cache.data);
                    }
                });
            }

            // Slider radio
            const slider = document.getElementById('radioSlider');
            slider.addEventListener('input', e => {
                this.radio = parseInt(e.target.value);
                document.getElementById('radioValue').textContent = `${this.radio} km`;
                this.guardarPreferencias();
                if (this.cache.data && this.ubicacion) this.procesar(this.cache.data);
            });

            // Campo de búsqueda y botón X
            const inputDireccion = document.getElementById('direccionInput');
            const clearBtn = document.getElementById('clearBtn');
            if (inputDireccion) {
                inputDireccion.addEventListener('input', () => {
                    if (clearBtn) clearBtn.classList.toggle('show', inputDireccion.value.length > 0);
                });
            }
            if (clearBtn) {
                clearBtn.addEventListener('click', () => {
                    if (inputDireccion) {
                        inputDireccion.value = '';
                        clearBtn.classList.remove('show');
                        inputDireccion.focus();
                    }
                });
            }

            // Botón lupa
            const searchBtn = document.getElementById('searchIconBtn');
            if (searchBtn) {
                searchBtn.addEventListener('click', () => this.buscarDireccion());
            }

            // Enter en campo de búsqueda
            if (inputDireccion) {
                inputDireccion.addEventListener('keydown', e => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        this.buscarDireccion();
                    }
                });
            }

            // Botón GPS flotante
            const ubicacionBtn = document.getElementById('ubicacionBtn');
            if (ubicacionBtn) {
                ubicacionBtn.addEventListener('click', () => this.irAMiPosicion());
            }

            // Botón centrar en el mapa
            const centrarBtn = document.getElementById('centrarBtn');
            if (centrarBtn) {
                centrarBtn.addEventListener('click', () => this.centrarEnUbicacion());
            }

            // Al volver a la app (el móvil congela el GPS y los temporizadores en segundo plano)
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') {
                    this.detenerGPS();
                    return;
                }
                this.iniciarGPS();
                this.refrescarPrecios();
            });
            setInterval(() => {
                if (document.visibilityState === 'visible') this.refrescarPrecios();
            }, 60 * 1000);
        } catch (error) {
            console.error('Error vinculando eventos:', error);
        }
    }

    centrarEnUbicacion() {
        if (!this.ubicacion || (this.usarGPS && !this.posicionGPS)) {
            this.irAMiPosicion();
            return;
        }
        this.seguirMapa = true;
        this.mapa.setView([this.ubicacion.lat, this.ubicacion.lng], 16);
    }

    async arranqueAutomatico() {
        // Mostrar algo enseguida (última ubicación o Madrid) sin esperar al GPS:
        // cuando llega la primera posición, el mapa y la lista se recolocan solos.
        let inicial = null;
        try {
            inicial = JSON.parse(localStorage.getItem(this.keys.loc));
        } catch (error) {
            console.log('Error al cargar última ubicación:', error);
        }
        if (inicial && Number.isFinite(inicial.lat) && Number.isFinite(inicial.lng)) {
            this.ubicacion = { lat: inicial.lat, lng: inicial.lng };
            this.mapa.setView([this.ubicacion.lat, this.ubicacion.lng], 16);
        } else {
            this.ubicacion = { lat: 40.4168, lng: -3.7038 };
            this.mapa.setView([this.ubicacion.lat, this.ubicacion.lng], 12);
            document.getElementById('direccionInput').placeholder = 'Busca tu ciudad aquí...';
        }
        this.iniciarGPS();
        await this.cargarGasolineras();
    }

    iniciarGPS() {
        if (!navigator.geolocation) {
            this.errorGPS = 'este navegador no tiene GPS';
            this.mostrarResumen();
            return;
        }
        this.detenerGPS();
        const alRecibir = pos => this.actualizarPosicion(pos);
        // Primera posición rápida (red/wifi) y después seguimiento preciso
        navigator.geolocation.getCurrentPosition(alRecibir, () => {}, {
            enableHighAccuracy: false, timeout: 10000, maximumAge: 60000
        });
        this.watchId = navigator.geolocation.watchPosition(alRecibir, error => this.falloGPS(error), {
            enableHighAccuracy: true, timeout: 20000, maximumAge: 5000
        });
    }

    detenerGPS() {
        if (this.watchId === null) return;
        navigator.geolocation.clearWatch(this.watchId);
        this.watchId = null;
    }

    falloGPS(error) {
        console.warn('Error GPS:', error.code, error.message);
        // Un corte puntual no invalida una posición reciente
        if (error.code !== 1 && this.posicionGPS && Date.now() - this.posicionGPS.stamp < 60000) return;
        this.errorGPS = error.code === 1
            ? 'permite la ubicación a esta web en el navegador'
            : 'sin señal GPS';
        this.mostrarResumen();
    }

    actualizarPosicion(pos) {
        const primera = !this.posicionGPS;
        const teniaError = this.errorGPS !== '';
        this.posicionGPS = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            precision: pos.coords.accuracy,
            stamp: Date.now()
        };
        this.errorGPS = '';
        this.actualizarMarcadorUsuario();
        if (this.usarGPS) this.aplicarPosicionGPS(primera);
        if (teniaError) this.mostrarResumen();
    }

    // Usa la posición GPS como centro de la búsqueda
    aplicarPosicionGPS(forzar = false) {
        const { lat, lng } = this.posicionGPS;
        if (this.seguirMapa) {
            if (forzar) this.mapa.setView([lat, lng], 16);
            else this.mapa.panTo([lat, lng]);
        }
        const movido = !this.ubicacion ||
            this.calcularDistancia(this.ubicacion.lat, this.ubicacion.lng, lat, lng) >= MOVIMIENTO_MINIMO_KM;
        if (!forzar && !movido) return;
        this.ubicacion = { lat, lng };
        this.guardarPreferencias();
        if (this.cache.data) this.procesar(this.cache.data);
        if (forzar) this.reverseGeocode();
    }

    irAMiPosicion() {
        this.usarGPS = true;
        this.seguirMapa = true;
        this.errorGPS = '';
        if (this.posicionGPS) {
            this.aplicarPosicionGPS(true);
        } else {
            this.setInfo('🔍 Obteniendo GPS…');
        }
        this.iniciarGPS();
        this.refrescarPrecios();
    }

    async buscarDireccion() {
        const inputElement = document.getElementById('direccionInput');
        if (!inputElement) return;
        const q = inputElement.value.trim();
        if (!q) {
            alert('Introduce una dirección');
            return;
        }
        this.setInfo('🔍 Buscando…');
        try {
            const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=1&countrycodes=es`;
            const r = await Promise.race([
                fetch(url),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Búsqueda timeout')), 10000))
            ]);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const js = await r.json();
            if (!js.length) {
                throw new Error('No se encontró la dirección');
            }
            this.ubicacion = { lat: parseFloat(js[0].lat), lng: parseFloat(js[0].lon) };
            this.direccionActual = js[0].display_name;
            this.usarGPS = false; // no volver a la posición GPS hasta pulsar 📍
            this.mapa.setView([this.ubicacion.lat, this.ubicacion.lng], 16);
            this.guardarPreferencias();
            await this.cargarGasolineras();
        } catch (error) {
            console.error('Error búsqueda:', error);
            this.setInfo('❌ No se encontró la dirección. Prueba con otra ciudad.');
        }
    }

    async reverseGeocode() {
        if (!this.ubicacion) return;
        const inputElement = document.getElementById('direccionInput');
        const textoPrevio = inputElement ? inputElement.value : '';
        try {
            const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${this.ubicacion.lat}&lon=${this.ubicacion.lng}`;
            const r = await Promise.race([
                fetch(url),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Geocoding timeout')), 8000))
            ]);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const js = await r.json();
            // No pisar lo que el usuario haya escrito o buscado mientras tanto
            if (js.display_name && this.usarGPS && (!inputElement || inputElement.value === textoPrevio)) {
                this.direccionActual = js.display_name;
                const clearBtn = document.getElementById('clearBtn');
                if (inputElement) inputElement.value = js.display_name;
                if (clearBtn) clearBtn.classList.add('show');
            }
        } catch (error) {
            console.error('Error geocodificación inversa:', error);
        }
    }

    preciosCaducados() {
        return !this.cache.data || Date.now() - this.cache.stamp >= TTL_PRECIOS_MS;
    }

    refrescarPrecios() {
        // Como mucho un intento por minuto si el servicio falla
        if (this.preciosCaducados() && Date.now() - (this.ultimoIntento || 0) >= 60 * 1000) {
            this.cargarGasolineras();
        }
    }

    async cargarGasolineras() {
        if (this.cache.data) this.procesar(this.cache.data);
        if (!this.preciosCaducados()) return;

        const listadoElement = document.getElementById('listado');
        if (!this.cache.data) {
            this.setInfo('⛽ Cargando gasolineras…');
            if (listadoElement) {
                listadoElement.innerHTML = '<div class="loading"><div class="loading-spinner"></div>Cargando gasolineras...</div>';
            }
        }

        // Si ya hay una descarga en marcha, ella misma pintará el resultado
        if (!this.descarga) {
            this.descarga = this.actualizarPrecios().finally(() => { this.descarga = null; });
        }
        return this.descarga;
    }

    async actualizarPrecios() {
        const listadoElement = document.getElementById('listado');
        this.ultimoIntento = Date.now();
        try {
            const data = await this.descargarPrecios();
            this.cache = { stamp: Date.now(), data };
            this.errorPrecios = false;
            this.procesar(data);
        } catch (error) {
            console.error('Error cargando gasolineras:', error);
            this.errorPrecios = true;
            if (this.cache.data) {
                this.mostrarResumen(); // se conservan los últimos precios
            } else {
                this.setInfo('❌ No se han podido cargar los precios.');
                if (listadoElement) {
                    listadoElement.innerHTML = '<div class="loading">❌ El servicio de precios del Ministerio no responde.<br><br><button class="ruta-btn" id="reintentarBtn">Reintentar</button></div>';
                    document.getElementById('reintentarBtn').addEventListener('click', () => this.cargarGasolineras());
                }
            }
        }
    }

    async descargarPrecios() {
        let ultimoError;
        for (const url of URLS_PRECIOS) {
            const control = new AbortController();
            const limite = setTimeout(() => control.abort(), TIMEOUT_PRECIOS_MS);
            try {
                const r = await fetch(url, { signal: control.signal, cache: 'no-cache' });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                const data = await r.json();
                if (!data.ListaEESSPrecio?.length) throw new Error('Respuesta sin gasolineras');
                return data;
            } catch (error) {
                console.warn('Fallo al descargar precios:', url, error.message);
                ultimoError = error;
            } finally {
                clearTimeout(limite);
            }
        }
        throw ultimoError;
    }

    mostrarResumen() {
        if (!this.cache.data) {
            if (this.errorGPS) this.setInfo(`⚠️ GPS: ${this.errorGPS}`);
            return;
        }
        const partes = [`⛽ ${this.estacionesActuales.length} ${this.estacionesActuales.length === 1 ? "gasolinera" : "gasolineras"} en ${this.radio} km`];
        // "Fecha" viene como "30/12/2026 17:05:12"
        const fecha = /^(\d+\/\d+)\/\d+ (\d+:\d+)/.exec(this.cache.data.Fecha || '');
        if (fecha) partes.push(`precios del ${fecha[1]} a las ${fecha[2]}`);
        if (this.errorPrecios) partes.push('⚠️ no se han podido actualizar');
        if (this.errorGPS && this.usarGPS) partes.push(`⚠️ GPS: ${this.errorGPS}`);
        this.setInfo(partes.join(' · '));
    }

    procesar(data) {
        if (!data || !data.ListaEESSPrecio || !this.ubicacion) return;

        const estaciones = data.ListaEESSPrecio
            .map(e => {
                const lat = parseFloat(e.Latitud?.replace(',', '.'));
                const lng = parseFloat(e['Longitud (WGS84)']?.replace(',', '.'));
                const precio = parseFloat(e[this.combustible]?.replace(',', '.'));

                if (!lat || !lng || !precio) return null;

                const dist = this.calcularDistancia(this.ubicacion.lat, this.ubicacion.lng, lat, lng);
                if (dist > this.radio) return null;

                return {
                    id: e.IDEESS,
                    nombre: e['Rótulo'],
                    direccion: e['Dirección'],
                    municipio: e['Municipio'],
                    precio,
                    lat,
                    lng,
                    distancia: dist,
                    horario: e.Horario
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.precio - b.precio);

        // AÑADIDO: Guardar estaciones actuales para cálculos
        this.estacionesActuales = estaciones;

        this.actualizarListado(estaciones);
        this.actualizarMapa(estaciones);
        this.mostrarResumen();
        
        // Aplicar filtros solo al mapa después de actualizar
        setTimeout(() => this.aplicarFiltrosZoomMapa(), 100);
    }

    calcularDistancia(lat1, lng1, lat2, lng2) {
        const R = 6371;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLng = (lng2 - lng1) * Math.PI / 180;
        const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                  Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                  Math.sin(dLng/2) * Math.sin(dLng/2);
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    }

    calcularUmbrales(precios) {
        const sorted = [...precios].sort((a, b) => a - b);
        return [20, 40, 60, 80].map(p => this.percentil(sorted, p));
    }

    obtenerClasePrecio(precio, [p20, p40, p60, p80]) {
        if (precio <= p20) return 'muy-barato';
        if (precio <= p40) return 'barato';
        if (precio <= p60) return 'medio';
        if (precio <= p80) return 'caro';
        return 'muy-caro';
    }

    percentil(sorted, p) {
        const index = (p / 100) * (sorted.length - 1);
        const lower = Math.floor(index);
        const upper = Math.ceil(index);
        const weight = index % 1;
        return sorted[lower] * (1 - weight) + sorted[upper] * weight;
    }

    formatearHorario(horario) {
        if (!horario || horario.trim() === '') return 'No disponible';
        
        let horarioLimpio = horario
            .replace(/L-D:?\s*/g, 'L-D: ')
            .replace(/L-V:?\s*/g, 'L-V: ')
            .replace(/S-D:?\s*/g, 'S-D: ')
            .replace(/\s+/g, ' ')
            .trim();

        if (horarioLimpio.length > 50) {
            horarioLimpio = horarioLimpio.substring(0, 47) + '...';
        }

        return horarioLimpio;
    }

    actualizarListado(estaciones) {
        const listado = document.getElementById('listado');
        if (!listado) return;

        if (!estaciones.length) {
            listado.innerHTML = '<div class="loading">❌ No hay gasolineras en este radio</div>';
            return;
        }

        const umbrales = this.calcularUmbrales(estaciones.map(e => e.precio));
        const scroll = listado.scrollTop;
        listado.innerHTML = estaciones.map(e => {
            const clase = this.obtenerClasePrecio(e.precio, umbrales);
            const horarioFormateado = this.formatearHorario(e.horario);
            const logoSVG = this.obtenerLogoSVG(e.nombre);
            const nombreFormateado = this.formatearMarca(e.nombre);
            
            return `
                <div class="gasolinera-card ${clase}${e.id === this.seleccionId ? ' selected' : ''}" data-id="${e.id}">
                    <div class="gasolinera-header">
                        <div class="gasolinera-brand-wrapper">
                            ${logoSVG}
                            <div class="gasolinera-nombre">${nombreFormateado}</div>
                        </div>
                        <div class="precio-badge ${clase}">${e.precio.toFixed(3)}€</div>
                    </div>
                    <div class="gasolinera-info">${e.direccion}, ${e.municipio}</div>
                    <div class="gasolinera-horario">🕒 ${horarioFormateado}</div>
                    <div class="gasolinera-acciones">
                        <div class="gasolinera-distancia">${e.distancia.toFixed(1)} km</div>
                        <button class="ruta-btn" onclick="window.open('https://www.google.com/maps/dir/${this.ubicacion.lat},${this.ubicacion.lng}/${e.lat},${e.lng}')">Ruta</button>
                    </div>
                </div>
            `;
        }).join('');

        listado.scrollTop = scroll;

        listado.querySelectorAll('.gasolinera-card').forEach(card => {
            card.addEventListener('click', () => {
                const id = card.dataset.id;
                const estacion = estaciones.find(e => e.id === id);
                if (estacion) {
                    this.seleccionarEstacion(estacion, true); // Centrar mapa al pulsar desde abajo
                }
            });
        });
    }

    seleccionarEstacion(estacion, centrarMapa = true) {
        this.seleccionId = estacion.id;
        this.seguirMapa = false; // no apartar el mapa de la gasolinera elegida
        document.querySelectorAll('.gasolinera-card').forEach(c => c.classList.remove('selected'));
        const selectedCard = document.querySelector(`[data-id="${estacion.id}"]`);
        if (selectedCard) {
            selectedCard.classList.add('selected');
            selectedCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        
        // CORREGIDO: Marcar únicamente la gasolinera seleccionada por su ID único (no todas las de la marca)
        this.marcadores.forEach(marker => {
            marker.selected = (marker.id === estacion.id);
        });
        
        if (centrarMapa) {
            this.mapa.setView([estacion.lat, estacion.lng], 16);
        }
        
        const nombreFormateado = this.formatearMarca(estacion.nombre);
        this.setInfo(`📍 ${nombreFormateado} - ${estacion.precio.toFixed(3)}€`);
    }

    // Punto azul: solo la posición real del GPS, nunca una dirección buscada
    actualizarMarcadorUsuario() {
        if (!this.posicionGPS || !this.mapa) return;
        const punto = [this.posicionGPS.lat, this.posicionGPS.lng];
        const precision = Math.min(this.posicionGPS.precision || 100, 2000);

        if (this.marcadorUsuario) {
            this.marcadorUsuario.setLatLng(punto);
            this.circuloPrecisionUsuario.setLatLng(punto).setRadius(precision);
            return;
        }

        this.circuloPrecisionUsuario = L.circle(punto, {
            radius: precision,
            fillColor: '#1a56db',
            fillOpacity: 0.12,
            color: '#1a56db',
            weight: 1,
            opacity: 0.35,
            interactive: false
        }).addTo(this.mapa);

        // Azul vibrante con borde blanco
        this.marcadorUsuario = L.circleMarker(punto, {
            radius: 8,
            fillColor: '#1a56db',
            fillOpacity: 0.95,
            color: '#ffffff',
            weight: 2,
            opacity: 1,
            className: 'gps-user-marker'
        }).addTo(this.mapa);
    }

    actualizarMapa(estaciones) {
        this.marcadores.forEach(m => this.mapa.removeLayer(m));
        this.marcadores = [];

        if (!estaciones.length) return;

        const umbrales = this.calcularUmbrales(estaciones.map(e => e.precio));
        estaciones.forEach(e => {
            const clase = this.obtenerClasePrecio(e.precio, umbrales);
            const logoSVG = this.obtenerLogoSVG(e.nombre);
            const nombreFormateado = this.formatearMarca(e.nombre);

            const marker = L.marker([e.lat, e.lng], {
                icon: L.divIcon({
                    className: `mapa-marker ${clase}`,
                    // NUEVO: Texto en 2 líneas: Nombre de estación arriba, Precio abajo y Logo a la izquierda
                    html: `<div class="custom-map-pin ${clase}">
                        <div class="pin-logo-area">
                            ${logoSVG}
                        </div>
                        <div class="pin-text-area">
                            <div class="pin-brand-title">${nombreFormateado}</div>
                            <div class="pin-price-val">${e.precio.toFixed(3)}<span class="pin-currency">€</span></div>
                        </div>
                        <div class="pin-pointer"></div>
                    </div>`,
                    iconSize: [80, 30],
                    iconAnchor: [40, 30]
                }),
                title: e.nombre,
                className: clase
            });

            // Asignar ID único al marcador
            marker.id = e.id;

            // centrarMapa = false al pulsar sobre el marcador en el mapa
            marker.on('click', () => this.seleccionarEstacion(e, false));
            marker.selected = (e.id === this.seleccionId);
            this.marcadores.push(marker);
            marker.addTo(this.mapa);
        });
    }

    obtenerLogoSVG(nombre) {
        const n = nombre.toUpperCase();
        let key = '';
        let ext = 'ico';

        if (n.includes('REPSOL')) { key = 'repsol'; ext = 'svg'; }
        else if (n.includes('CEPSA')) key = 'cepsa';
        else if (n.includes('BP') || n.includes('BRITISH PETROLEUM')) key = 'bp';
        else if (n.includes('GALP')) key = 'galp';
        else if (n.includes('SHELL')) { key = 'shell'; ext = 'ico'; } // we have shell.ico
        else if (n.includes('PLENOIL')) key = 'plenoil';
        else if (n.includes('BALLENOIL')) key = 'ballenoil';
        else if (n.includes('PETROPRIX')) key = 'petroprix';
        else if (n.includes('AVIA')) key = 'avia';
        else if (n.includes('Q8')) key = 'q8';
        else if (n.includes('CAMPSA')) key = 'campsa';
        else if (n.includes('PETRONOR')) key = 'petronor';
        else if (n.includes('BONAREA')) key = 'bonarea';
        else if (n.includes('VALCARCE')) key = 'valcarce';
        else if (n.includes('CARREFOUR')) { key = 'carrefour'; ext = 'svg'; }
        else if (n.includes('ALCAMPO')) { key = 'alcampo'; ext = 'ico'; } // we have alcampo.ico which is perfect!
        else if (n.includes('EROSKI')) key = 'eroski';
        else if (n.includes('MEROIL')) key = 'meroil';
        else if (n.includes('DISA')) key = 'disa';
        else if (n.includes('TAMOIL')) key = 'tamoil';
        else if (n.includes('ESCLAT') || n.includes('BONPREU')) key = 'esclat';
        else if (n.includes('SARAS')) key = 'saras';
        else if (n.includes('BEROIL')) key = 'beroil';

        // Custom inline SVGs as bulletproof fallback if image loading fails
        let fallbackSVG = '';
        
        if (n.includes('REPSOL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><ellipse cx="12" cy="6.5" rx="8.5" ry="3.5" fill="#FF4E00" /><ellipse cx="12" cy="11.5" rx="9" ry="4" fill="#FFB800" /><ellipse cx="12" cy="17" rx="8.5" ry="3.5" fill="#002A54" /></svg>`;
        } else if (n.includes('CEPSA')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#E30613" /><path d="M7 12a5 5 0 0 1 8-4M17 12a5 5 0 0 1-8 4" stroke="#FFF" stroke-width="3" fill="none" stroke-linecap="round" /></svg>`;
        } else if (n.includes('BP') || n.includes('BRITISH PETROLEUM')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00853F" /><path d="M12 3 L13.5 8 L18.5 6.5 L15.5 10.5 L20.5 12 L15.5 13.5 L18.5 17.5 L13.5 16 L12 21 L10.5 16 L5.5 17.5 L8.5 13.5 L3.5 12 L8.5 10.5 L5.5 6.5 L10.5 8 Z" fill="#FFD100" /><circle cx="12" cy="12" r="4.5" fill="#FFFFFF" /><circle cx="12" cy="12" r="2.5" fill="#00853F" /></svg>`;
        } else if (n.includes('GALP')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FF6600" /><path d="M12 4a8 8 0 0 1 8 8c0 4.4-3.6 8-8 8s-8-3.6-8-8c0-2 1-4 3-5.5S10 4 12 4z" fill="#FFF" opacity="0.85"/><circle cx="12" cy="12" r="3.5" fill="#FF6600" /></svg>`;
        } else if (n.includes('SHELL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FFD500" /><path d="M12 4.5C9.5 4.5 7 6.5 7 10c0 2.5 1.5 5 3 6l-0.8 1.5h5.6L14 16c1.5-1 3-3.5 3-6 0-3.5-2.5-5.5-5-5.5z" fill="#E30613" /><path d="M12 6.2c-1.5 0-3 1.2-3 3.8 0 1.8 1 3.5 2.2 4.2l-0.4 1h2.4l-0.4-1c1.2-.7 2.2-2.4 2.2-4.2 0-2.6-1.5-3.8-3-3.8z" fill="#FFD500" /></svg>`;
        } else if (n.includes('PLENOIL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#002D62" /><path d="M12 4.5s5 4 5 8a5 5 0 0 1-10 0c0-4 5-8 5-8z" fill="#FF6600" /><path d="M12 6s3 2.5 3 6a3 3 0 0 1-6 0c0-3.5 3-6 3-6z" fill="#FFF" opacity="0.35" /></svg>`;
        } else if (n.includes('BALLENOIL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00529B" /><path d="M5 12c0-3.5 3-6.5 7-6.5s7 3 7 6.5c0 2-1.5 3.5-3.5 3.5-.8 0-1.5-.3-2-.7l-.5.7h-2l-.5-.7c-.5.4-1.2.7-2 .7-2 0-3.5-1.5-3.5-3.5z" fill="#FFF" /><circle cx="12" cy="12" r="2" fill="#00529B" /></svg>`;
        } else if (n.includes('PETROPRIX')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#0099FF" /><path d="M8 7h5a3.5 3.5 0 0 1 0 7H10v4H8V7zm2 2v3h3a1.5 1.5 0 1 0 0-3H10z" fill="#FFF" /><circle cx="15.5" cy="15.5" r="3.5" fill="#00CC66" /></svg>`;
        } else if (n.includes('AVIA')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#E30613" /><path d="M12 5.5 L17.5 16.5 L6.5 16.5 Z" fill="#FFF" /><circle cx="12" cy="12.5" r="2.5" fill="#E30613" /></svg>`;
        } else if (n.includes('Q8')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FF8000" /><path d="M12 6a5 5 0 1 0 3 9l2 2v-1a5 5 0 0 0-5-10zm0 2a3 3 0 1 1-3 3 3 3 0 0 1 3-3z" fill="#FFF" /><path d="M15 15l2 2" stroke="#FFF" stroke-width="2" stroke-linecap="round" /></svg>`;
        } else if (n.includes('CAMPSA')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#002D62" /><path d="M6 7h12v2H6V7zm0 4h12v2H6v-2zm0 4h12v2H6v-2z" fill="#FFD100" /><path d="M9 5h6v14H9V5z" fill="#E30613" /></svg>`;
        } else if (n.includes('PETRONOR')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#006633" /><path d="M6 8 L18 8 L12 18 Z" fill="#FFF" /><path d="M8 9 L16 9 L12 16 Z" fill="#E30613" /></svg>`;
        } else if (n.includes('BONAREA')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00A2E8" /><path d="M8 8a4 4 0 0 1 8 0v8a4 4 0 0 1-8 0V8z" fill="#FFF" /><circle cx="12" cy="12" r="2.5" fill="#3F48CC" /></svg>`;
        } else if (n.includes('VALCARCE')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#1A1A1A" /><path d="M12 4.5 L19.5 12 L12 19.5 L4.5 12 Z" fill="#E30613" /><circle cx="12" cy="12" r="3.5" fill="#FFF" /></svg>`;
        } else if (n.includes('CARREFOUR')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#0056B3" /><path d="M12 6a6 6 0 0 0-6 6c0 3.3 2.7 6 6 6l-2-6 2-6z" fill="#E30613" /><path d="M12 6c3.3 0 6 2.7 6 6 0 3.3-2.7 6-6 6l2-6-2-6z" fill="#FFF" /></svg>`;
        } else if (n.includes('ALCAMPO')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#E30613" /><path d="M7 14c1.5-2 4-5 6-5s3 2 3 3-1 3-3 3-4-1-6-1z" fill="#FFF" /><circle cx="15" cy="11" r="2" fill="#E30613" /></svg>`;
        } else if (n.includes('EROSKI')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#E30613" /><circle cx="12" cy="12" r="5" fill="#FFF" /><path d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" fill="#0056B3" /></svg>`;
        } else if (n.includes('MEROIL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00529B" /><path d="M7 17 V7 L12 12 L17 7 V17" stroke="#00CC66" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>`;
        } else if (n.includes('DISA')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FFCC00" /><path d="M12 12c1.5-1.5 3-1 3 1s-1.5 2-3 0c-1.5 2-3 0-3-0s1.5-2.5 3-1z" fill="#E30613" /><circle cx="12" cy="12" r="1.5" fill="#FFF" /></svg>`;
        } else if (n.includes('TAMOIL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FFF" stroke="#E30613" stroke-width="1" /><circle cx="12" cy="12" r="7" fill="#00529B" /><path d="M8 12 L16 12" stroke="#FFF" stroke-width="2" /></svg>`;
        } else if (n.includes('ESCLAT') || n.includes('BONPREU')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#FF6600" /><path d="M6 12a6 6 0 0 1 12 0c0 3.3-6 8-6 8s-6-4.7-6-8z" fill="#002D62" /><circle cx="12" cy="12" r="2" fill="#FFF" /></svg>`;
        } else if (n.includes('SARAS')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00529B" /><path d="M6 12 A6 6 0 0 1 18 12 Z" fill="#FF6600" /></svg>`;
        } else if (n.includes('BEROIL')) {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#00994C" /><path d="M7 6h6a3 3 0 0 1 0 6H7V6zm0 6h6a3 3 0 0 1 0 6H7v-6zm2-4v2h4a1 1 0 1 0 0-2H9zm0 6v2h4a1 1 0 1 0 0-2H9z" fill="#FFCC00" /></svg>`;
        } else {
            fallbackSVG = `<svg viewBox="0 0 24 24" style="display:block;"><circle cx="12" cy="12" r="10" fill="#475569" /><path d="M8.5 7.5h5c.8 0 1.5.7 1.5 1.5v7.5H8.5V7.5zm7.5 3.8c0-1.1-.8-1.9-1.9-1.9H13v6c0 .4.4.8.8.8s.8-.4.8-.8v-3h.8v2.2c0 .4.4.8.8.8s.8-.4.8-.8v-3.8zm-5-2.2H9.8v1.5h1.2V9.1zm0 3H9.8v1.5h1.2v-1.5z" fill="#FFF" /></svg>`;
        }

        const escapedFallback = fallbackSVG.replace(/"/g, "'");

        if (key) {
            return `<img src="logos/${key}.${ext}" class="brand-logo-img" alt="${key}" onerror="this.onerror=null; this.outerHTML='${escapedFallback}';" style="width:100%; height:100%; object-fit:contain; border-radius:50%; background:#fff; display:block;" />`;
        }

        return fallbackSVG;
    }

    formatearMarca(nombre) {
        const n = nombre.toUpperCase();
        if (n.includes('REPSOL')) return 'Repsol';
        if (n.includes('CEPSA')) return 'Cepsa';
        if (n.includes('BP') || n.includes('BRITISH PETROLEUM')) return 'BP';
        if (n.includes('GALP')) return 'Galp';
        if (n.includes('SHELL')) return 'Shell';
        if (n.includes('PLENOIL')) return 'Plenoil';
        if (n.includes('BALLENOIL')) return 'Ballenoil';
        if (n.includes('PETROPRIX')) return 'Petroprix';
        if (n.includes('AVIA')) return 'Avia';
        if (n.includes('Q8')) return 'Q8';
        if (n.includes('CAMPSA')) return 'Campsa';
        if (n.includes('PETRONOR')) return 'Petronor';
        if (n.includes('BONAREA')) return 'Bonarea';
        if (n.includes('VALCARCE')) return 'Valcarce';
        if (n.includes('CARREFOUR')) return 'Carrefour';
        if (n.includes('ALCAMPO')) return 'Alcampo';
        if (n.includes('EROSKI')) return 'Eroski';
        if (n.includes('MEROIL')) return 'Meroil';
        if (n.includes('DISA')) return 'Disa';
        if (n.includes('TAMOIL')) return 'Tamoil';
        if (n.includes('ESCLAT')) return 'Esclat';
        if (n.includes('BONPREU')) return 'Bonpreu';
        if (n.includes('SARAS')) return 'Saras';
        if (n.includes('BEROIL')) return 'Beroil';
        
        return nombre.split(' ')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(' ');
    }

    setInfo(text) {
        const info = document.getElementById('mapaInfo');
        if (info) info.textContent = text;
        const resInfo = document.getElementById('resultadosInfo');
        if (resInfo) resInfo.textContent = text;
    }
}

document.addEventListener('DOMContentLoaded', () => new GasolinerasApp());
