// 屏幕边缘吸附 / 防越界的纯几何逻辑。
//
// 不依赖 Tauri 运行时，便于单元测试；lib.rs 负责把窗口与显示器信息转换成这里的
// `Rect`，调用 `snap_position` 后把结果写回窗口。
//
// 坐标系与 Tauri 的 `PhysicalPosition` / `PhysicalRect` 一致：物理像素，原点在
// 虚拟桌面左上角（多显示器时副屏坐标可能为负）。

/// 物理像素矩形：左上角 + 宽高。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn right(&self) -> i32 {
        self.x.saturating_add(self.width as i32)
    }

    pub fn bottom(&self) -> i32 {
        self.y.saturating_add(self.height as i32)
    }

    pub fn center(&self) -> (i32, i32) {
        (
            self.x.saturating_add((self.width / 2) as i32),
            self.y.saturating_add((self.height / 2) as i32),
        )
    }

    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }

    /// 两个矩形的相交面积；不相交时为 0。
    pub fn intersection_area(&self, other: &Rect) -> u64 {
        let w = self.right().min(other.right()) - self.x.max(other.x);
        let h = self.bottom().min(other.bottom()) - self.y.max(other.y);
        if w <= 0 || h <= 0 {
            0
        } else {
            w as u64 * h as u64
        }
    }

    /// 点到矩形的最近距离平方（点在矩形内时为 0）。
    fn distance_sq_to_point(&self, x: i32, y: i32) -> i64 {
        let dx = if x < self.x {
            self.x as i64 - x as i64
        } else if x >= self.right() {
            x as i64 - self.right() as i64 + 1
        } else {
            0
        };
        let dy = if y < self.y {
            self.y as i64 - y as i64
        } else if y >= self.bottom() {
            y as i64 - self.bottom() as i64 + 1
        } else {
            0
        };
        dx * dx + dy * dy
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    Left,
    Right,
    Top,
    Bottom,
}

/// 选出窗口所在（或最近）的屏幕工作区。
fn select_screen(screens: &[Rect], win: &Rect) -> Option<usize> {
    if screens.is_empty() {
        return None;
    }

    let (cx, cy) = win.center();
    if let Some(i) = screens.iter().position(|s| s.contains(cx, cy)) {
        return Some(i);
    }

    // 窗口中心不在任何屏幕内（例如被拖到屏幕外）：优先选相交面积最大的。
    let mut best = 0usize;
    let mut best_area = 0u64;
    for (i, s) in screens.iter().enumerate() {
        let area = win.intersection_area(s);
        if area > best_area {
            best_area = area;
            best = i;
        }
    }
    if best_area > 0 {
        return Some(best);
    }

    // 完全不相交：选离窗口中心最近的屏幕。
    let mut best_dist = i64::MAX;
    for (i, s) in screens.iter().enumerate() {
        let d = s.distance_sq_to_point(cx, cy);
        if d < best_dist {
            best_dist = d;
            best = i;
        }
    }
    Some(best)
}

/// 判断当前屏幕的某条边是否与另一块屏幕相邻（共享边界）。
///
/// 相邻屏幕之间不应该吸附，否则窗口无法跨屏拖动；判断时要求窗口中心落在相邻
/// 屏幕的垂直/水平范围内，避免窗口被吸到另一块屏幕未覆盖的空白区域。
fn edge_is_shared(screens: &[Rect], active: usize, side: Side, win: &Rect) -> bool {
    let s = screens[active];
    let (cx, cy) = win.center();
    screens.iter().enumerate().any(|(j, o)| {
        if j == active {
            return false;
        }
        match side {
            Side::Left => {
                o.x < s.x && o.right() >= s.x && cy >= o.y && cy < o.bottom()
            }
            Side::Right => {
                o.right() > s.right()
                    && o.x <= s.right()
                    && cy >= o.y
                    && cy < o.bottom()
            }
            Side::Top => {
                o.y < s.y && o.bottom() >= s.y && cx >= o.x && cx < o.right()
            }
            Side::Bottom => {
                o.bottom() > s.bottom()
                    && o.y <= s.bottom()
                    && cx >= o.x
                    && cx < o.right()
            }
        }
    })
}

/// 把窗口左上角坐标吸附到屏幕边缘，并保证窗口不越出屏幕工作区。
///
/// - `position`：窗口左上角的物理像素坐标；
/// - `size`：窗口外框的物理像素尺寸；
/// - `screens`：所有显示器的工作区（Windows 上是去掉任务栏后的 rcWork）；
/// - `threshold`：距离边缘多少物理像素以内就吸附。
pub fn snap_position(
    position: (i32, i32),
    size: (u32, u32),
    screens: &[Rect],
    threshold: i32,
) -> (i32, i32) {
    if screens.is_empty() || size.0 == 0 || size.1 == 0 {
        return position;
    }

    let win = Rect::new(position.0, position.1, size.0, size.1);
    let Some(active) = select_screen(screens, &win) else {
        return position;
    };
    let s = screens[active];
    let threshold = threshold.max(0);
    let w = size.0 as i32;
    let h = size.1 as i32;

    let open_left = edge_is_shared(screens, active, Side::Left, &win);
    let open_right = edge_is_shared(screens, active, Side::Right, &win);
    let open_top = edge_is_shared(screens, active, Side::Top, &win);
    let open_bottom = edge_is_shared(screens, active, Side::Bottom, &win);

    let x = snap_axis_edges(
        position.0,
        s.x,
        s.right() - w,
        open_left,
        open_right,
        threshold,
    );
    let y = snap_axis_edges(
        position.1,
        s.y,
        s.bottom() - h,
        open_top,
        open_bottom,
        threshold,
    );

    (x, y)
}

/// 把窗口外框尺寸收缩到不超过当前屏幕工作区。
///
/// 窗口被拉到比屏幕还大时，保留宽度/高度合法部分，避免窗口永远越界；
/// 正常情况下返回原尺寸。
pub fn fit_size(position: (i32, i32), size: (u32, u32), screens: &[Rect]) -> (u32, u32) {
    if screens.is_empty() || size.0 == 0 || size.1 == 0 {
        return size;
    }
    let win = Rect::new(position.0, position.1, size.0, size.1);
    let Some(active) = select_screen(screens, &win) else {
        return size;
    };
    let s = screens[active];
    (size.0.min(s.width), size.1.min(s.height))
}

/// 处理单轴（水平或垂直）的越界与吸附。
///
/// `open_*` 表示该侧与其它屏幕相邻，可以自由越过；否则该侧是桌面外沿，需要
/// 限制在屏幕工作区内，并在距离边缘 `threshold` 以内时吸附到边缘。
fn snap_axis_edges(
    value: i32,
    min: i32,
    max: i32,
    open_min: bool,
    open_max: bool,
    threshold: i32,
) -> i32 {
    match (open_min, open_max) {
        (true, true) => value,
        (false, true) => snap_min(value, min, threshold),
        (true, false) => snap_max(value, max, threshold),
        (false, false) => {
            if max < min {
                // 窗口比屏幕还宽/高：优先贴左上角，保证标题栏和左侧可见。
                min
            } else {
                snap_axis(value, min, max, threshold)
            }
        }
    }
}

/// 只有最小值一侧受约束：低于 min 时夹到 min，靠近 min 时吸附到 min。
fn snap_min(value: i32, min: i32, threshold: i32) -> i32 {
    if value <= min.saturating_add(threshold) {
        min
    } else {
        value
    }
}

/// 只有最大值一侧受约束：高于 max 时夹到 max，靠近 max 时吸附到 max。
fn snap_max(value: i32, max: i32, threshold: i32) -> i32 {
    if value >= max.saturating_sub(threshold) {
        max
    } else {
        value
    }
}

/// 两侧都受约束：越界时夹回区间，靠近任一边缘时吸附到最近的边缘。
fn snap_axis(value: i32, min: i32, max: i32, threshold: i32) -> i32 {
    let near_min = value <= min.saturating_add(threshold);
    let near_max = value >= max.saturating_sub(threshold);
    match (near_min, near_max) {
        (true, true) => {
            // 区间很窄时两边都算“靠近”，选更近的一边。
            let dist_min = (value as i64 - min as i64).abs();
            let dist_max = (value as i64 - max as i64).abs();
            if dist_min <= dist_max {
                min
            } else {
                max
            }
        }
        (true, false) => min,
        (false, true) => max,
        (false, false) => value,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primary() -> Rect {
        // 1920x1080，底部任务栏 48px，工作区 1920x1032
        Rect::new(0, 0, 1920, 1032)
    }

    fn win() -> (u32, u32) {
        (320, 480)
    }

    #[test]
    fn far_from_edges_keeps_position() {
        let screens = [primary()];
        assert_eq!(
            snap_position((500, 300), win(), &screens, 16),
            (500, 300)
        );
    }

    #[test]
    fn snaps_to_right_edge_when_within_threshold() {
        let screens = [primary()];
        // 右边缘位置是 1920 - 320 = 1600
        assert_eq!(
            snap_position((1590, 300), win(), &screens, 16),
            (1600, 300)
        );
        assert_eq!(
            snap_position((1580, 300), win(), &screens, 16),
            (1580, 300)
        );
    }

    #[test]
    fn clamps_when_pushed_past_right_edge() {
        let screens = [primary()];
        assert_eq!(
            snap_position((1900, 300), win(), &screens, 16),
            (1600, 300)
        );
    }

    #[test]
    fn snaps_to_top_right_corner_when_pushed_past_both() {
        let screens = [primary()];
        assert_eq!(
            snap_position((2000, -100), win(), &screens, 16),
            (1600, 0)
        );
    }

    #[test]
    fn snaps_to_left_and_top_edges() {
        let screens = [primary()];
        assert_eq!(
            snap_position((-50, 10), win(), &screens, 16),
            (0, 0)
        );
    }

    #[test]
    fn bottom_edge_uses_work_area_not_full_monitor() {
        let screens = [primary()];
        // 底部工作区边缘 1032，窗口高 480 -> y = 552
        assert_eq!(
            snap_position((500, 1000), win(), &screens, 16),
            (500, 552)
        );
        assert_eq!(
            snap_position((500, 545), win(), &screens, 16),
            (500, 552)
        );
    }

    #[test]
    fn window_larger_than_screen_pins_to_origin() {
        let screens = [Rect::new(0, 0, 300, 400)];
        assert_eq!(
            snap_position((100, 100), (320, 480), &screens, 16),
            (0, 0)
        );
    }

    #[test]
    fn no_screens_keeps_position() {
        assert_eq!(
            snap_position((123, 456), win(), &[], 16),
            (123, 456)
        );
    }

    #[test]
    fn multi_monitor_side_by_side_allows_crossing_shared_edge() {
        // 两块 1920x1080 并排，第二块工作区也是 1032 高
        let screens = [
            Rect::new(0, 0, 1920, 1032),
            Rect::new(1920, 0, 1920, 1032),
        ];

        // 在第一块屏幕右边界附近：不应吸附到 1600
        let (x, y) = snap_position((1700, 300), win(), &screens, 16);
        assert_eq!((x, y), (1700, 300));

        // 跨过边界后继续向右，最终吸附到第二块屏幕的右边缘
        let (x, y) = snap_position((3700, 300), win(), &screens, 16);
        assert_eq!((x, y), (3520, 300));

        // 第二块屏幕左边缘附近也不吸附（与第一块相邻）
        let (x, y) = snap_position((1930, 300), win(), &screens, 16);
        assert_eq!((x, y), (1930, 300));
    }

    #[test]
    fn multi_monitor_stacked_allows_crossing_shared_edge() {
        let screens = [
            Rect::new(0, 0, 1920, 1032),
            Rect::new(0, 1080, 1920, 1040),
        ];

        // 两块屏幕垂直方向有 48px 间隙（任务栏区域），第一块底部仍是外沿
        let (_, y) = snap_position((500, 545), win(), &screens, 16);
        assert_eq!(y, 552);

        // 第二块屏幕顶部与第一块不相邻（中间有间隙），按外沿吸附
        let (_, y) = snap_position((500, 1080 + 10), win(), &screens, 16);
        assert_eq!(y, 1080);

        // 第二块屏幕底部是外沿
        let (_, y) = snap_position((500, 1080 + 1040), win(), &screens, 16);
        assert_eq!(y, 1080 + 1040 - 480);
    }

    #[test]
    fn offset_monitor_edge_only_shared_when_aligned() {
        // 副屏在主屏右侧，但只覆盖上半部分（y: 0..540）
        let screens = [
            Rect::new(0, 0, 1920, 1032),
            Rect::new(1920, 0, 1280, 540),
        ];

        // 窗口中心 y=340 落在副屏高度内：主屏右边缘是共享的，不吸附
        let (x, _) = snap_position((1700, 100), win(), &screens, 16);
        assert_eq!(x, 1700);

        // 窗口中心 y=800 不在副屏高度内：主屏右边缘是外沿，应吸附到 1600
        let (x, _) = snap_position((1700, 800), win(), &screens, 16);
        assert_eq!(x, 1600);
    }

    #[test]
    fn negative_coordinates_for_left_monitor() {
        // 主屏右侧，副屏在左侧（x 为负）
        let screens = [
            Rect::new(0, 0, 1920, 1032),
            Rect::new(-1920, 0, 1920, 1032),
        ];

        // 拖到最左边屏幕的左上角之外
        let (x, y) = snap_position((-2000, -100), win(), &screens, 16);
        assert_eq!((x, y), (-1920, 0));
    }

    #[test]
    fn fit_size_clamps_to_active_screen() {
        let screens = [primary()];
        assert_eq!(fit_size((500, 300), (320, 480), &screens), (320, 480));
        assert_eq!(fit_size((500, 300), (2500, 480), &screens), (1920, 480));
        assert_eq!(fit_size((500, 300), (320, 2000), &screens), (320, 1032));
        assert_eq!(fit_size((500, 300), (2500, 2000), &screens), (1920, 1032));
    }

    #[test]
    fn fit_size_uses_screen_with_larger_intersection() {
        let screens = [
            Rect::new(0, 0, 1920, 1032),
            Rect::new(1920, 0, 1280, 1032),
        ];
        // 大部分在第二块屏幕（1280 宽）上：应收敛到 1280
        assert_eq!(fit_size((2000, 100), (2000, 480), &screens), (1280, 480));
    }
}
