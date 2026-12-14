// usbfake: a stand-in libusb-1.0.dylib that pretends to be a Push 3 display.
// The Push 3 helper sees one device (vid 2982 pid 1969), its startup queries
// get the replies recorded from a real Push 3 (firmware 1.5.4, 2026-10-30),
// and every screen frame it sends is decoded and handed to the sink below.
//
// Sink: the latest decoded frame, 960x160 pixels, 16-bit BGR565
// little-endian, line stride 1920 bytes, is written to $USBFAKE_DIR/frame.bin
// only when its pixels differ from the last one written (the first frame is always written;
// written to frame.<pid>.tmp then renamed, so readers never see a torn frame);
// $USBFAKE_DIR/usbfake.log gets one line per command and a frame count.
//
// Build: clang -arch arm64 -arch x86_64 -dynamiclib -O2 -o libusb-1.0.dylib \
//        -install_name @rpath/libusb-1.0.dylib -framework CoreMIDI -framework CoreFoundation usbfake.c ../midispy/midispy.c
// (midispy logs the helper's MIDI ports and its traffic with Live while $USBFAKE_DIR/midispy.on exists)
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include <errno.h>

typedef struct libusb_context libusb_context;
typedef struct libusb_device libusb_device;
typedef struct libusb_device_handle libusb_device_handle;
struct libusb_device_descriptor {
    uint8_t bLength, bDescriptorType; uint16_t bcdUSB;
    uint8_t bDeviceClass, bDeviceSubClass, bDeviceProtocol, bMaxPacketSize0;
    uint16_t idVendor, idProduct, bcdDevice;
    uint8_t iManufacturer, iProduct, iSerialNumber, bNumConfigurations;
};
struct libusb_transfer;
typedef void (*libusb_transfer_cb_fn)(struct libusb_transfer *);
struct libusb_iso_packet_descriptor { unsigned int length, actual_length; int status; };
struct libusb_transfer {
    libusb_device_handle *dev_handle; uint8_t flags; unsigned char endpoint;
    unsigned char type; unsigned int timeout; int status; int length;
    int actual_length; libusb_transfer_cb_fn callback; void *user_data;
    unsigned char *buffer; int num_iso_packets;
    struct libusb_iso_packet_descriptor iso_packet_desc[0];
};
struct timeval;
enum { LIBUSB_SUCCESS = 0, LIBUSB_ERROR_INVALID_PARAM = -2, LIBUSB_ERROR_NO_DEVICE = -4, LIBUSB_ERROR_TIMEOUT = -7,
       LIBUSB_ERROR_NO_MEM = -11 };
enum { TRANSFER_COMPLETED = 0, TRANSFER_TIMED_OUT = 2, TRANSFER_CANCELLED = 3 };

#define FRAME_BYTES 327680
#define LINE_BYTES 2048
#define LINE_PIXELS 960
#define LINES 160

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;          // log, reply queue, pending completions
static pthread_mutex_t frame_mu = PTHREAD_MUTEX_INITIALIZER;    // frame state; taken before mu, never inside it
static FILE *lg;
static char dir[1024];
static int fake_device, fake_handle;              // addresses used as opaque pointers
static unsigned long frames;
static double now(void);
static void tl(const char *fmt, ...);

static double now(void) { struct timeval tv; gettimeofday(&tv, 0); return tv.tv_sec + tv.tv_usec / 1e6; }
static void tl(const char *fmt, ...) {
    if (!lg) return;
    pthread_mutex_lock(&mu);
    fprintf(lg, "%.6f ", now());
    va_list ap; va_start(ap, fmt); vfprintf(lg, fmt, ap); va_end(ap);
    fputc('\n', lg); fflush(lg);
    pthread_mutex_unlock(&mu);
}

__attribute__((constructor)) static void setup(void) {
    // unset USBFAKE_DIR: $TMPDIR/virtual-push, the same folder pushbridge and run.sh use
    const char *d = getenv("USBFAKE_DIR");
    if (d) strlcpy(dir, d, sizeof dir);
    else { const char *t = getenv("TMPDIR"); snprintf(dir, sizeof dir, "%s/virtual-push", t ? t : "/tmp"); mkdir(dir, 0700); }
    char p[1100]; snprintf(p, sizeof p, "%s/usbfake.log", dir); lg = fopen(p, "a");
    tl("usbfake loaded pid=%d", getpid());
}

// --- recorded replies (40 bytes each) ---------------------------------------
static const unsigned char reply_sysinfo[40] = {
    0xfe,0x00,0xf0,0xff,0x01,0x06,0x00,0x00,0x5b,0x00,0x00,0x01,0x03,0x01,0x01,0x00,
    0x01,0x00,0x00,0x00, 0x23,0x01,0x00,0x00, 0x04,0x00,0x05,0x01,0,0,0,0, 0,0,0,0,0,0,0,0 };
    // dummy serial 1 at 16..19, uptime (s) at 20..23, package version 1.5.4 at 24..27
static const unsigned char reply_fw_head[29] = {
    0xff,0x00,0xf0,0xff,0xe0,0x0a,0x00,0x00,0x18,0x82,0x02,0x00,0x45,0x00,0x00,0x00,
    0x00,0x00,0x03,0x00,0x90,0xac,0x02,0x00,0x86,0x75,0x4e,0x4f,0x00 };
struct fw { unsigned char sub; unsigned char tail[11]; };
static const struct fw fw_tail[] = {
    { 0x06, {0x75,0x00,0x00,0x01,0x14,0xa6,0x19,0x73,0xb1,0x69,0x6c} },   // pmc 1.20
    { 0x08, {0x35,0x00,0x00,0x01,0x09,0x5e,0xc6,0xe4,0xeb,0x73,0x2e} },   // apc 1.9
    { 0x07, {0x55,0x00,0x00,0x0d,0x00,0x00,0x00,0xcd,0x57,0xe1,0x16} },   // xySensor 0.13
    { 0x00, {0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00} },   // startupImage 0.0
    { 0x09, {0x97,0x01,0x00,0x00,0x00,0x07,0x00,0xed,0xd1,0xdd,0xe4} },   // imagery 0.7
};

// reply queue (the helper writes one command, then reads one reply)
static unsigned char replies[16][40]; static unsigned rhead, rtail;
static void push_reply(const unsigned char *r) {
    pthread_mutex_lock(&mu);
    int full = rtail - rhead >= 16; if (!full) { memcpy(replies[rtail % 16], r, 40); rtail++; }
    pthread_mutex_unlock(&mu);
    if (full) tl("reply queue full (16), reply dropped");
}
static int pop_reply(unsigned char *out) {
    pthread_mutex_lock(&mu);
    int ok = rhead != rtail; if (ok) { memcpy(out, replies[rhead % 16], 40); rhead++; }
    pthread_mutex_unlock(&mu); return ok;
}

// --- frame sink --------------------------------------------------------------
static const unsigned char key[4] = {0xe7, 0xf3, 0xe7, 0xff};
static int expect_frame;
// last_raw: the pixel bytes of the last frame written, still XOR-encoded (each line's 128 padding bytes left out).
// Equal encoded pixels decode to equal pixels, so an unchanged frame is found without decoding it.
static unsigned char out[LINES * LINE_PIXELS * 2], last_raw[LINES * LINE_PIXELS * 2];
static int have_last;
// decodes and writes one frame; caller holds frame_mu. Returns 0, or the errno when frame.bin could not be written.
static int sink_frame_locked(const unsigned char *buf) {
    int same = have_last;
    for (int y = 0; y < LINES && same; y++)
        same = !memcmp(buf + y * LINE_BYTES, last_raw + y * LINE_PIXELS * 2, LINE_PIXELS * 2);
    if (!same) {
        // the key repeats every 4 bytes and each line starts at a multiple of 4: XOR 8 bytes at a time
        const uint64_t k8 = (uint64_t)key[0] | (uint64_t)key[1] << 8 | (uint64_t)key[2] << 16 | (uint64_t)key[3] << 24;
        const uint64_t k = k8 | k8 << 32;
        for (int y = 0; y < LINES; y++) {
            const unsigned char *src = buf + y * LINE_BYTES;
            unsigned char *dst = out + y * LINE_PIXELS * 2;
            for (int i = 0; i < LINE_PIXELS * 2; i += 8) { uint64_t v; memcpy(&v, src + i, 8); v ^= k; memcpy(dst + i, &v, 8); }
        }
        char tmp[1100], fin[1100];
        snprintf(tmp, sizeof tmp, "%s/frame.%d.tmp", dir, getpid()); snprintf(fin, sizeof fin, "%s/frame.bin", dir);
        FILE *f = fopen(tmp, "wb"); if (!f) return errno ? errno : EIO;
        size_t w = fwrite(out, 1, sizeof out, f);
        int bad = fclose(f) != 0 || w != sizeof out || rename(tmp, fin) != 0;
        if (bad) { int e = errno ? errno : EIO; unlink(tmp); return e; }
        for (int y = 0; y < LINES; y++) memcpy(last_raw + y * LINE_PIXELS * 2, buf + y * LINE_BYTES, LINE_PIXELS * 2);
        have_last = 1;
    }
    return 0;
}
static void sink_frame(const unsigned char *buf) {
    pthread_mutex_lock(&frame_mu);
    int err = sink_frame_locked(buf); unsigned long n = ++frames;
    pthread_mutex_unlock(&frame_mu);
    if (err) tl("frame.bin write failed: %s", strerror(err));
    if (n == 1 || n % 500 == 0) tl("frames=%lu", n);
    usleep(20000);   // a real Push takes ~20 ms per frame over USB; keep the helper's pace
}

// --- OUT handling ---------------------------------------------------------------
static void handle_out(const unsigned char *d, int len) {
    if (len == 16 && d[0] == 0xff && d[1] == 0xcc && d[2] == 0xaa && d[3] == 0x88) {
        pthread_mutex_lock(&frame_mu); expect_frame = 1; pthread_mutex_unlock(&frame_mu); return; }
    if (len == FRAME_BYTES) {
        pthread_mutex_lock(&frame_mu); int ex = expect_frame; expect_frame = 0; pthread_mutex_unlock(&frame_mu);
        if (ex) { sink_frame(d); return; }
    }
    if (len == 16 && d[0] == 0xf8 && d[1] == 0xf8 && d[2] == 0x13 && d[3] == 0x13) {
        unsigned char cmd = d[4], sub = d[8];
        tl("command %02x sub %02x", cmd, sub);
        if (cmd == 0x0a) { push_reply(reply_sysinfo); return; }
        if (cmd == 0x01) {
            unsigned char r[40]; memcpy(r, reply_fw_head, 29); memset(r + 29, 0, 11);
            for (unsigned i = 0; i < sizeof fw_tail / sizeof *fw_tail; i++)
                if (fw_tail[i].sub == sub) memcpy(r + 29, fw_tail[i].tail, 11);
            push_reply(r); return;
        }
        unsigned char zero[40] = {0}; push_reply(zero);
        tl("UNKNOWN command, replied zeros"); return;
    }
    char hx[3 * 16 + 1] = ""; for (int i = 0; i < len && i < 16; i++) sprintf(hx + 3 * i, "%02x ", d[i]);
    tl("unexpected OUT len=%d %s", len, hx);
}

// --- libusb API -------------------------------------------------------------------
int libusb_init(libusb_context **c) { if (c) *c = (libusb_context *)&fake_device; tl("init"); return 0; }
void libusb_exit(libusb_context *c) { (void)c; tl("exit"); }
int libusb_set_option(libusb_context *c, int o, ...) { (void)c; (void)o; return 0; }
const char *libusb_error_name(int e) { static _Thread_local char b[32]; snprintf(b, sizeof b, "FAKE_ERR_%d", e); return b; }
const char *libusb_strerror(int e) { return libusb_error_name(e); }
long libusb_get_device_list(libusb_context *c, libusb_device ***l) {
    (void)c; if (!l) return LIBUSB_ERROR_INVALID_PARAM;
    libusb_device **a = calloc(2, sizeof *a); if (!a) return LIBUSB_ERROR_NO_MEM;
    a[0] = (libusb_device *)&fake_device; *l = a; return 1;
}
void libusb_free_device_list(libusb_device **l, int u) { (void)u; free(l); }
int libusb_get_device_descriptor(libusb_device *d, struct libusb_device_descriptor *desc) {
    (void)d; memset(desc, 0, sizeof *desc);
    desc->bLength = 18; desc->bDescriptorType = 1; desc->bcdUSB = 0x0200; desc->bDeviceClass = 239;
    desc->bDeviceSubClass = 2; desc->bDeviceProtocol = 1; desc->bMaxPacketSize0 = 64;
    desc->idVendor = 0x2982; desc->idProduct = 0x1969; desc->bcdDevice = 0x0100;
    desc->iManufacturer = 1; desc->iProduct = 2; desc->iSerialNumber = 3; desc->bNumConfigurations = 1;
    return 0;
}
int libusb_open(libusb_device *d, libusb_device_handle **h) { (void)d; *h = (libusb_device_handle *)&fake_handle; tl("open"); return 0; }
void libusb_close(libusb_device_handle *h) { (void)h; tl("close"); }
int libusb_claim_interface(libusb_device_handle *h, int i) { (void)h; tl("claim %d", i); return 0; }
int libusb_release_interface(libusb_device_handle *h, int i) { (void)h; tl("release %d", i); return 0; }
int libusb_hotplug_register_callback(libusb_context *c, int ev, int fl, int vid, int pid, int cls, void *cb, void *ud, int *handle) {
    (void)c; (void)fl; (void)cls; (void)cb; (void)ud; tl("hotplug_register ev=%d vid=%04x pid=%04x", ev, vid, pid);
    if (handle) *handle = 1; return 0;
}
int libusb_hotplug_deregister_callback(libusb_context *c, int h) { (void)c; (void)h; return 0; }

int libusb_bulk_transfer(libusb_device_handle *h, unsigned char ep, unsigned char *data, int len, int *actual, unsigned int timeout) {
    (void)h; (void)timeout;
    if (!data || len < 0) return LIBUSB_ERROR_INVALID_PARAM;
    if (ep & 0x80) {
        if (len >= 40 && pop_reply(data)) { if (actual) *actual = 40; return 0; }
        if (actual) *actual = 0; tl("bulk IN with no reply queued"); return LIBUSB_ERROR_TIMEOUT;
    }
    handle_out(data, len); if (actual) *actual = len; return 0;
}

// async: completions are delivered from libusb_handle_events_timeout, like the real thing
// The queue grows as needed (a dropped transfer would leave the helper waiting for it forever). A transfer already
// queued is not queued twice: its status is updated in place, so its callback runs once. A transfer stays in the queue
// until its own callback is about to run, so a callback that cancels a later one in the same batch updates it in place.
static struct libusb_transfer **pending; static size_t np, pcap;
static pthread_cond_t pending_cv = PTHREAD_COND_INITIALIZER;    // signalled (under mu) when a completion is queued
static int complete_later(struct libusb_transfer *t, int status, int actual) {
    int ok = 1;
    pthread_mutex_lock(&mu);
    t->status = status; t->actual_length = actual;
    size_t i = 0; while (i < np && pending[i] != t) i++;
    if (i == np) {
        if (np == pcap) {
            size_t nc = pcap ? pcap * 2 : 64; struct libusb_transfer **a = realloc(pending, nc * sizeof *a);
            if (a) { pending = a; pcap = nc; } else ok = 0;
        }
        if (ok) { pending[np++] = t; pthread_cond_signal(&pending_cv); }
    }
    pthread_mutex_unlock(&mu);
    if (!ok) tl("out of memory: transfer completion dropped");
    return ok ? 0 : LIBUSB_ERROR_NO_MEM;
}
struct libusb_transfer *libusb_alloc_transfer(int n) {
    if (n < 0) return NULL;
    return calloc(1, sizeof(struct libusb_transfer) + (size_t)n * sizeof(struct libusb_iso_packet_descriptor));
}
void libusb_free_transfer(struct libusb_transfer *t) { free(t); }
int libusb_submit_transfer(struct libusb_transfer *t) {
    if (!t || t->length < 0 || (!t->buffer && t->length > 0)) return LIBUSB_ERROR_INVALID_PARAM;
    if (t->endpoint & 0x80) {
        if (t->length >= 40 && pop_reply(t->buffer)) return complete_later(t, TRANSFER_COMPLETED, 40);
        tl("async IN with no reply queued"); return complete_later(t, TRANSFER_TIMED_OUT, 0);
    }
    handle_out(t->buffer, t->length); return complete_later(t, TRANSFER_COMPLETED, t->length);
}
int libusb_cancel_transfer(struct libusb_transfer *t) {
    if (!t) return LIBUSB_ERROR_INVALID_PARAM;
    return complete_later(t, TRANSFER_CANCELLED, 0);
}
// Waits up to tv for a completion and runs every queued callback. A NULL or zero tv waits 1 ms, as this fake always
// did, so a caller that polls with a zero timeout never spins.
int libusb_handle_events_timeout(libusb_context *c, struct timeval *tv) {
    (void)c;
    long long wait_ns = tv && (tv->tv_sec > 0 || tv->tv_usec > 0) ? (long long)tv->tv_sec * 1000000000LL + (long long)tv->tv_usec * 1000LL
                                                                   : 1000000LL;
    uint64_t end = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + (uint64_t)wait_ns;   // monotonic: a clock change cannot stretch it
    pthread_mutex_lock(&mu);
    while (!np) {
        uint64_t t = clock_gettime_nsec_np(CLOCK_UPTIME_RAW); if (t >= end) break;
        struct timespec rel = { (time_t)((end - t) / 1000000000ull), (long)((end - t) % 1000000000ull) };
        pthread_cond_timedwait_relative_np(&pending_cv, &mu, &rel);
    }
    // the batch: what is queued now, taken one at a time from the front; what callbacks queue waits for the next call
    for (size_t left = np; left > 0; left--) {
        struct libusb_transfer *t = pending[0];
        memmove(pending, pending + 1, --np * sizeof *pending);
        pthread_mutex_unlock(&mu);
        if (t->callback) t->callback(t);                            // unlocked: a callback may submit or cancel
        pthread_mutex_lock(&mu);
    }
    pthread_mutex_unlock(&mu);
    return 0;
}
