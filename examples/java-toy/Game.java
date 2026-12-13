import java.util.ArrayList;
import java.util.List;

public class Game {
    public static Game INSTANCE;

    public static class Vec {
        public double x;
        public double y;
        Vec(double x, double y) { this.x = x; this.y = y; }
        public String toString() { return "(" + x + ", " + y + ")"; }
    }

    public static class Entity {
        protected String name;
        protected Vec pos;
        Entity(String name, double x, double y) { this.name = name; this.pos = new Vec(x, y); }
        public void tick() { }
    }

    public static class Player extends Entity {
        private int health = 20;
        private float hunger = 20f;
        private boolean flying = false;
        private final List<String> inventory = new ArrayList<>();
        Player(String name) { super(name, 0, 64); inventory.add("pickaxe"); }
        public int heal(int amount) { health = Math.min(20, health + amount); return health; }
        public void hurt(float amount) { health = Math.max(0, health - Math.round(amount)); }
        @Override public void tick() { pos.x += 0.25; hunger = Math.max(0f, hunger - 0.01f); }
    }

    public static class Zombie extends Entity {
        int damage = 3;
        Zombie(double x, double y) { super("zombie", x, y); }
    }

    private final List<Entity> entities = new ArrayList<>();
    private long ticks;
    private String weather = "clear";

    public Entity spawn(String kind, double x, double y) {
        Entity e = kind.equals("zombie") ? new Zombie(x, y) : new Player(kind);
        entities.add(e);
        return e;
    }

    public void tick() {
        ticks++;
        for (Entity e : entities) e.tick();
    }

    public static void main(String[] args) throws Exception {
        INSTANCE = new Game();
        INSTANCE.spawn("steve", 0, 64);
        INSTANCE.spawn("zombie", 12, 64);
        while (true) {
            INSTANCE.tick();
            if (INSTANCE.ticks % 40 == 0) System.out.println("ticks=" + INSTANCE.ticks + " entities=" + INSTANCE.entities.size());
            Thread.sleep(25);
        }
    }
}
