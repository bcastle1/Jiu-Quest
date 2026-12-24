// Contact planes for the offline paired gi solve. Every triangle belongs
// to a cell, including its boundary vertices. One clear plane is sufficient
// to rule out all triangle intersections between two cells.
#include <algorithm>
#include <cfloat>
#include <cmath>
#include <cstdint>
#include <vector>

// Classic uses Y-up and padded skin palettes. Packed study clips keep
// their existing Z-up world and their original 134-bone stride.
#ifndef JQ_CONTACT_STRIDE
#define JQ_CONTACT_STRIDE 134
#endif

struct Point {
    float x, y, z;
    Point operator+(Point b) const { return {x + b.x, y + b.y, z + b.z}; }
    Point operator-(Point b) const { return {x - b.x, y - b.y, z - b.z}; }
    Point operator*(float a) const { return {x * a, y * a, z * a}; }
    float dot(Point b) const { return x * b.x + y * b.y + z * b.z; }
    Point cross(Point b) const { return {y * b.z - z * b.y, z * b.x - x * b.z, x * b.y - y * b.x}; }
    Point unit() const { return (*this) * (1.f / std::sqrt(std::max(1.e-15f, dot(*this)))); }
};

#ifdef JQ_CONTACT_Y_UP
constexpr Point up = {0, 1, 0};
inline float height(Point p) { return p.y; }
#else
constexpr Point up = {0, 0, 1};
inline float height(Point p) { return p.z; }
#endif

struct Vertex {
    Point p, n;
    uint8_t color[4];
    uint16_t joint[4];
    float w[4];
};
static_assert(sizeof(Vertex) == 52, "Unexpected wardrobe layout");
struct Matrix {
    float m[12];
    Point operator*(Point p) const {
        return {p.x * m[0] + p.y * m[1] + p.z * m[2] + m[3], p.x * m[4] + p.y * m[5] + p.z * m[6] + m[7],
                p.x * m[8] + p.y * m[9] + p.z * m[10] + m[11]};
    }
};
struct Hit {
    int frame, pair, a, b;
    Point normal;
    float gap;
};
static_assert(sizeof(Hit) == 32, "Unexpected contact layout");
struct Cell {
    int first, last;
    Point center, half;
    int floor;
    bool ready;
    void update(const Point *p, int begin, int end) {
        ready = false;
        first = begin;
        last = end;
        Point l = p[first], h = l;
        floor = first;
        for (int i = first + 1; i < last; i++) {
            Point v = p[i];
            if (height(v) < height(l))
                floor = i;
            l = {std::min(l.x, v.x), std::min(l.y, v.y), std::min(l.z, v.z)};
            h = {std::max(h.x, v.x), std::max(h.y, v.y), std::max(h.z, v.z)};
        }
        center = (l + h) * .5f;
        half = (h - l) * .5f;
    }
    bool far(const Cell &b, float r) const {
        Point d = center - b.center, w = half + b.half;
        return std::abs(d.x) > w.x + r || std::abs(d.y) > w.y + r || std::abs(d.z) > w.z + r;
    }
    void support(const Point *p, int n, const float *axes, float *out) {
        if (ready)
            return;
        std::fill(out, out + n, -FLT_MAX);
        for (int i = first; i < last; i++) {
            Point q = p[i];
            for (int k = 0; k < n; k++)
                out[k] = std::max(out[k], q.x * axes[k] + q.y * axes[n + k] + q.z * axes[2 * n + k]);
        }
        ready = true;
    }
    float top(const Point *p, Point dir) const {
        float m = -FLT_MAX;
        for (int i = first; i < last; i++)
            m = std::max(m, p[i].dot(dir));
        return m;
    }
    int extreme(const Point *p, Point dir) const {
        float m = -FLT_MAX;
        int k = first;
        for (int i = first; i < last; i++) {
            float d = p[i].dot(dir);
            if (d > m) {
                m = d;
                k = i;
            }
        }
        return k;
    }
};

#ifdef _WIN32
#define EXPORT __declspec(dllexport)
#else
#define EXPORT
#endif
extern "C" EXPORT int planes(int frames, const Matrix *poses, const Vertex *v, int count, const int *offsets,
                             int num, const int *pairs, const float *margins, int n, const float *axes,
                             const Point *hints, int refine, Hit *hits, int capacity, float *distances) {
    std::vector<Point> points(offsets[count]);
    Point *p = points.data();
    std::vector<Cell> cells(count);
    std::vector<float> cache(count * n);
    int total = 0;
    for (int f = 0; f < frames; f++) {
        const Matrix *pose = poses + JQ_CONTACT_STRIDE * f;
        for (int i = 0; i < offsets[count]; i++) {
            const Vertex &a = v[i];
            Point q = (pose[a.joint[0]] * a.p) * a.w[0];
            for (int j = 1; j < 4; j++)
                if (a.w[j] > 0)
                    q = q + (pose[a.joint[j]] * a.p) * a.w[j];
            p[i] = q;
        }
        for (int c = 0; c < count; c++)
            cells[c].update(p, offsets[c], offsets[c + 1]);
        for (int pair = 0; pair < num; pair++) {
            int ia = pairs[2 * pair], ib = pairs[2 * pair + 1];
            Cell &a = cells[ia];
            float margin = margins[pair];
            if (ib < 0) {
                if (height(p[a.floor]) < margin) {
                    if (total >= capacity)
                        return -1;
                    hits[total++] = {f, pair, a.floor, -1, up, height(p[a.floor])};
                }
                continue;
            }
            Cell &b = cells[ib];
            if (a.far(b, margin))
                continue;
            float *sa = cache.data() + ia * n;
            float *sb = cache.data() + ib * n;
            a.support(p, n, axes, sa);
            b.support(p, n, axes, sb);
            Point hint = hints ? hints[f * count + ia] - hints[f * count + ib] : Point{};
            float score = -FLT_MAX, gap = -FLT_MAX;
            Point normal = {};
            for (int k = 0; k < n; k++) {
                float d = -sa[k < n / 2 ? k + n / 2 : k - n / 2] - sb[k];
                gap = std::max(d, gap);
                Point axis = {axes[k], axes[n + k], axes[2 * n + k]};
                float s = d + hint.dot(axis);
                if (s > score) {
                    score = s;
                    normal = axis;
                }
            }
            if (gap > margin)
                continue;
            if (total >= capacity)
                return -1;
            if (distances) {
                for (int k = 0; k < n; k++)
                    distances[total * n + k] = -sa[k < n / 2 ? k + n / 2 : k - n / 2] - sb[k];
            }
            for (int r = 0; r < refine; r++) {
                float t = .16f * std::pow(.48f, float(r));
                Point d = normal;
                Point u = d.cross(std::abs(d.x) > .8f ? Point{0, 1, 0} : Point{1, 0, 0}).unit();
                Point w = d.cross(u);
                for (Point axis : {u, u * (-1), w, w * (-1)}) {
                    Point q = (d + axis * t).unit();
                    float s = -a.top(p, q * (-1)) - b.top(p, q) + q.dot(hint);
                    if (s > score) {
                        normal = q;
                        score = s;
                    }
                }
            }
            int i = a.extreme(p, normal * (-1)), j = b.extreme(p, normal);
            hits[total++] = {f, pair, i, j, normal, (p[i] - p[j]).dot(normal)};
        }
    }
    return total;
}