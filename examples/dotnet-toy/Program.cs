using System;
using System.Collections.Generic;
using System.Threading;

namespace NetToy
{
    public struct Vector2
    {
        public float X;
        public float Y;
        public Vector2(float x, float y) { X = x; Y = y; }
        public override string ToString() => $"({X}, {Y})";
    }

    public enum Mood { Calm, Brave, Tired }

    public abstract class Entity
    {
        public string Name { get; set; }
        public Vector2 Position;
        public virtual void Update() { }
    }

    public class Farmer : Entity
    {
        private int stamina = 270;
        public int Money { get; private set; } = 500;
        public Mood Mood = Mood.Calm;
        public List<string> Items = new List<string> { "hoe", "watering can" };
        public void Spend(int amount) => Money -= amount;
        public int Rest(int amount) { stamina = Math.Min(270, stamina + amount); return stamina; }
        public override void Update() { Position.X += 0.5f; }
    }

    public class Slime : Entity
    {
        public int Damage = 5;
    }

    public class Game
    {
        public static Game Instance;
        private readonly List<Entity> entities = new List<Entity>();
        public int Day { get; set; } = 1;
        public long Ticks;

        public Entity Spawn(string kind, float x, float y)
        {
            Entity e = kind == "slime" ? new Slime() : new Farmer();
            e.Name = kind + entities.Count;
            e.Position = new Vector2(x, y);
            entities.Add(e);
            return e;
        }

        public void Tick()
        {
            Ticks++;
            foreach (var e in entities) e.Update();
        }

        public static void Main()
        {
            Instance = new Game();
            Instance.Spawn("farmer", 0, 0);
            Instance.Spawn("slime", 10, 4);
            while (true)
            {
                Instance.Tick();
                if (Instance.Ticks % 40 == 0) Console.WriteLine($"ticks={Instance.Ticks}");
                Thread.Sleep(25);
            }
        }
    }
}
